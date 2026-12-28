import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "../../bim-ui/src/ui/button";
import { Card, Input, Label, NativeSelect, Textarea } from "../../bim-ui/src/ui/form";
import { Badge } from "../../bim-ui/src/ui/primitives";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
// The theme file only, not the package index: the index pulls in the React components.
import { themeStyleSheet } from "../../bim-ui/src/theme-css";
import { effectiveAttribution, environmentFault } from "./attribution";
import { z } from "zod";
import { CHECKS_SCHEMA, type RunChecks } from "./check";
import { readTraceEvents, runSummarySchema } from "./stored-run";
import type { RunSummary } from "./run-one";

/**
 * The trace reader: one static HTML file per run folder (`reader.html`), with
 * the run's summaries and traces inside it and no outside asset. A person
 * reads each trace top to bottom and types a note. It shows facts only; it
 * names no failure mode and gives no score.
 *
 * Notes: opened through `npm run mutinybench -- read <run-id>` they are saved
 * to `<run folder>/notes.json`. Opened as a file they stay in the browser
 * until "Download notes.json" is pressed.
 */

export const NOTES_SCHEMA = "mutinybench.notes/1";
const MAX_TEXT = 12_000;

function trimmed(value: unknown): unknown {
  if (typeof value === "string") return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}\n… [${value.length - MAX_TEXT} more characters; the full text is in trace.jsonl]` : value;
  if (Array.isArray(value)) return value.map(trimmed);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trimmed(v)]));
  return value;
}

type Event = Record<string, unknown>;

/** A trace as the reader needs it: tool calls whole, protocol chatter as one line each. */
function readerEvents(traceFile: string): Event[] {
  const events: Event[] = [];
  for (const event of readTraceEvents(traceFile)) {
    if (event.type === "mcp") {
      const { message, ...rest } = event;
      const text = JSON.stringify(message);
      events.push(text.length <= 1500 ? event : { ...rest, message_chars: text.length });
    } else if (event.type === "model_captured") {
      const { diff: _diff, ...rest } = event;
      events.push(rest);
    } else events.push(Object.fromEntries(Object.entries(event).map(([k, v]) => [k, trimmed(v)])));
  }
  return events;
}

function tail(file: string, chars: number): string {
  if (!existsSync(file)) return "";
  const text = readFileSync(file, "utf8");
  return text.length > chars ? `… ${text.slice(-chars)}` : text;
}

/** A run's summary as the reader shows it: `attribution_rederived` is set when the trace, not the saved summary, says "environment". */
export type ReaderSummary = RunSummary & { readonly attribution_rederived?: true };

export interface ReaderData {
  readonly manifest: unknown;
  readonly runs: readonly { readonly key: string; readonly summary: ReaderSummary; readonly events: readonly Event[]; readonly stderr_tail: string; readonly checks?: RunChecks | null }[];
}

const status = z.enum(["pass", "fail", "unchecked"]);
const count = z.number().int().nonnegative();
const checksSchema: z.ZodType<RunChecks> = z.looseObject({
  schema: z.literal(CHECKS_SCHEMA), run_id: z.string(), request_id: z.string(), rep: count,
  checks_from: z.string(), checks_from_digest: z.string().optional(), attribution: z.string(), verdict: status,
  counts: z.looseObject({ pass: count, fail: count, unchecked: count }),
  items: z.array(z.looseObject({
    id: z.string(), group: z.enum(["positive", "negative", "nothing_else_changed"]), on: z.string(),
    text: z.string(), status, reason: z.string(), required: z.literal(true).optional(),
  })),
});

function readForDisplay<T>(file: string, schema: z.ZodType<T>): T {
  const text = readFileSync(file, "utf8");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`Cannot read ${file}. Expected JSON.`);
  }
  const parsed = schema.safeParse(trimmed(value));
  if (!parsed.success) throw new Error(`Cannot read ${file}. Check ${parsed.error.issues[0]?.path.join(".") || "the stored data"}.`);
  return parsed.data;
}

export function readerData(runDir: string): ReaderData {
  const manifestFile = path.join(runDir, "manifest.json");
  const runs: ReaderData["runs"][number][] = [];
  for (const entry of readdirSync(runDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
    for (const rep of readdirSync(path.join(runDir, entry.name)).sort((a, b) => Number(a) - Number(b))) {
      const dir = path.join(runDir, entry.name, rep);
      const file = path.join(dir, "summary.json");
      if (!existsSync(file)) continue;
      const saved = readForDisplay(file, runSummarySchema);
      const events = readerEvents(path.join(dir, "trace.jsonl"));
      // A summary written before "environment" existed: the trace still shows the runner that didn't start.
      const effective = effectiveAttribution(saved, events);
      const summary: ReaderSummary = effective.rederived ? { ...saved, attribution: effective.attribution, environment: environmentFault(events), attribution_rederived: true } : saved;
      const checksFile = path.join(dir, "checks.json");
      const checks = existsSync(checksFile) ? readForDisplay(checksFile, checksSchema) : null;
      runs.push({ key: `${entry.name}/${rep}`, summary, events, stderr_tail: tail(path.join(dir, "agent-stderr.txt"), 3000), checks });
    }
  }
  return { manifest: existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, "utf8")) : null, runs };
}

const STYLE = `
*{box-sizing:border-box}
body{margin:0;font:14px/1.45 var(--mutiny-font-body);background:var(--mutiny-canvas);color:var(--mutiny-text)}
h1,h2,h3{font-family:var(--mutiny-font-heading);font-weight:var(--mutiny-heading-weight);margin:0}
h1{font-size:16px} h2{font-size:15px;margin:18px 0 6px} h3{font-size:13px;margin:10px 0 4px}
button,input,select,textarea{font:inherit;color:var(--mutiny-text);background:var(--mutiny-field);border:1px solid var(--mutiny-border);border-radius:var(--mutiny-radius);padding:4px 8px}
button{cursor:pointer;background:var(--mutiny-surface)} button:hover{background:var(--mutiny-subtle)}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,summary:focus-visible,li:focus-visible{outline:2px solid var(--mutiny-focus-ring);outline-offset:1px}
header{display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:8px 12px;background:var(--mutiny-surface);border-bottom:1px solid var(--mutiny-border)}
header .grow{flex:1}
.muted{color:var(--mutiny-muted)}
main{display:grid;grid-template-columns:340px 1fr;height:calc(100vh - 46px)}
nav{border-right:1px solid var(--mutiny-border);background:var(--mutiny-panel);display:flex;flex-direction:column;min-height:0}
nav .filters{padding:8px;display:grid;gap:6px;border-bottom:1px solid var(--mutiny-border)}
nav .filters input,nav .filters select{width:100%}
nav ul{list-style:none;margin:0;padding:0;overflow:auto;flex:1}
nav li{padding:6px 10px;border-bottom:1px solid var(--mutiny-border);cursor:pointer}
nav li:hover{background:var(--mutiny-subtle)}
nav li[aria-current="true"]{background:var(--mutiny-accent-subtle)}
nav li .id{font-family:var(--mutiny-font-mono);font-weight:600}
article{overflow:auto;padding:14px 20px 60px;min-width:0}
.badge{display:inline-block;font-size:12px;padding:0 6px;margin:0 4px 2px 0;border:1px solid var(--mutiny-border);border-radius:var(--mutiny-radius);background:var(--mutiny-surface);white-space:nowrap}
.badge.warn{border-color:var(--mutiny-warning);color:var(--mutiny-warning)}
.badge.bad{border-color:var(--mutiny-danger);color:var(--mutiny-danger)}
.badge.note{background:var(--mutiny-accent-subtle)}
.card{background:var(--mutiny-surface);border:1px solid var(--mutiny-border);border-radius:var(--mutiny-radius);padding:10px 12px;margin:6px 0}
.request{font-size:15px;white-space:pre-wrap}
pre{font:12px/1.4 var(--mutiny-font-mono);background:var(--mutiny-field);border:1px solid var(--mutiny-border);border-radius:var(--mutiny-radius);padding:8px;margin:4px 0;overflow:auto;max-height:420px;white-space:pre-wrap;word-break:break-word}
details{background:var(--mutiny-surface);border:1px solid var(--mutiny-border);border-radius:var(--mutiny-radius);margin:4px 0;padding:0 10px}
details>summary{cursor:pointer;padding:6px 0;font-family:var(--mutiny-font-mono);font-size:13px}
details[open]{padding-bottom:8px}
.line{font:12px/1.5 var(--mutiny-font-mono);color:var(--mutiny-muted);padding:1px 10px}
table{border-collapse:collapse} td,th{border:1px solid var(--mutiny-border);padding:2px 8px;text-align:left;font-size:13px;vertical-align:top}
textarea{width:100%;min-height:110px}
.saved{font-size:12px}
@media (max-width:800px){main{grid-template-columns:1fr;height:auto}nav ul{max-height:40vh}}
`;

/** The page's own script. It only reads the data and draws it; text goes in through textContent. */
const SCRIPT = String.raw`
const DATA = JSON.parse(document.getElementById("data").textContent);
const RUN_ID = DATA.manifest ? DATA.manifest.run_id : "run";
const SERVED = location.protocol.startsWith("http");
const STORE = "mutinybench-notes:" + RUN_ID;
let notes = {};
let current = null;
const $ = (id) => document.getElementById(id);
const el = (tag, attrs, ...kids) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) { if (k === "text") node.textContent = v; else if (k === "class") node.className = v; else node.setAttribute(k, v); }
  for (const kid of kids) if (kid !== null && kid !== undefined) node.append(kid);
  return node;
};
const pretty = (v) => typeof v === "string" ? v : JSON.stringify(v, null, 2);
const secs = (ms) => ms === null || ms === undefined ? "no answer" : (ms / 1000).toFixed(ms < 10000 ? 2 : 1) + " s";
const component = (id, text, cls) => {
  const node = $(id).content.firstElementChild.cloneNode(true);
  if (text !== undefined) node.textContent = text;
  if (cls) node.classList.add(cls);
  return node;
};

function badges(s, checks) {
  const f = s.flags; const out = [];
  const add = (text, cls) => out.push(component("badge-template", text, cls));
  if (checks) add("checks: " + checks.verdict + " (" + checks.counts.pass + "/" + checks.counts.fail + "/" + checks.counts.unchecked + ")", checks.verdict === "fail" ? "bad" : checks.verdict === "unchecked" ? "warn" : undefined);
  if (s.attribution === "harness_fault") add("harness fault", "bad");
  if (s.attribution === "environment") add(s.environment && s.environment.source === "agent_service" ? "environment: the agent's model service stopped it" : "environment: the script runner didn't start", "bad");
  if (s.attribution === "timeout") add("stopped at the time limit", "warn");
  if (f.exit_nonzero) add("exit " + (s.agent_exit ? s.agent_exit.code : "?"), "warn");
  add(s.mcp.tool_calls + " tool calls");
  if (s.mcp.tool_errors) add(s.mcp.tool_errors + " tool errors", "warn");
  add(f.applied ? "applied" : "nothing applied");
  add(f.model_changed ? "model changed" : "model unchanged");
  add(f.replied ? "replied" : "no reply");
  return out;
}

function matches(run) {
  const s = run.summary; const q = $("q").value.trim().toLowerCase(); const flag = $("flag").value; const task = $("task").value;
  if (task && s.request.task !== task) return false;
  if (q && !(run.key + " " + s.request.text + " " + s.request.discipline + " " + s.request.model).toLowerCase().includes(q)) return false;
  const f = s.flags; const noted = !!(notes[run.key] && notes[run.key].note.trim());
  const tests = { applied: f.applied, "not-applied": !f.applied, changed: f.model_changed, unchanged: !f.model_changed, replied: f.replied, "no-reply": !f.replied, timeout: f.timed_out, fault: f.harness_fault, environment: s.attribution === "environment", agent: s.attribution === "agent", "exit-nonzero": f.exit_nonzero, "no-tools": !f.called_tools, "tool-errors": s.mcp.tool_errors > 0, noted, "not-noted": !noted, "checks-pass": !!run.checks && run.checks.verdict === "pass", "checks-fail": !!run.checks && run.checks.verdict === "fail", "checks-unchecked": !!run.checks && run.checks.verdict === "unchecked" };
  return !flag || !!tests[flag];
}

function drawList() {
  const list = $("list"); list.replaceChildren();
  const shown = DATA.runs.filter(matches);
  for (const run of shown) {
    const s = run.summary;
    const li = el("li", { tabindex: "0", "aria-current": String(current === run.key) },
      el("div", {}, el("span", { class: "id", text: run.key }), el("span", { class: "muted", text: "  " + s.request.task + " · " + s.request.discipline })),
      el("div", {}, ...badges(s, run.checks), notes[run.key] && notes[run.key].note.trim() ? component("badge-template", "note", "note") : null));
    li.onclick = () => show(run.key);
    li.onkeydown = (e) => { if (e.key === "Enter") show(run.key); };
    list.append(li);
  }
  const noted = DATA.runs.filter((r) => notes[r.key] && notes[r.key].note.trim()).length;
  $("count").textContent = shown.length + " of " + DATA.runs.length + " traces shown · " + noted + " with a note";
}

function callBlock(start, end) {
  const args = start.arguments || {};
  const script = args.script && typeof args.script === "object" ? args.script : null;
  const head = "#" + start.seq + "  " + start.name + "  ·  " + (end ? secs(end.duration_ms) : "no answer") + (end && end.status ? "  ·  " + end.status : "") + (end && end.is_error ? "  ·  error" : "");
  const keys = Object.entries(args).filter(([k]) => k !== "script").map(([k, v]) => k + "=" + (typeof v === "string" ? v : JSON.stringify(v))).join("  ");
  const box = el("details", {}, el("summary", { text: head + (keys ? "    " + keys.slice(0, 160) : "") + (script ? "    script" + (script.id ? " " + script.id : "") : "") }));
  box.append(el("div", { class: "muted", text: "at " + secs(start.t_ms) + " into the run" }));
  if (script && typeof script.source === "string") box.append(el("h3", { text: "Script" }), el("pre", { text: script.source }));
  const rest = script ? Object.assign({}, args, { script: Object.assign({}, script, script.source ? { source: "(shown above)" } : {}) }) : args;
  box.append(el("h3", { text: "Arguments" }), el("pre", { text: pretty(rest) }));
  box.append(el("h3", { text: "Result" }), el("pre", { text: end ? pretty(end.protocol_error !== undefined ? { protocol_error: end.protocol_error } : end.result) : "The call had no answer when the run ended." }));
  return box;
}

function diffTable(diff) {
  if (!diff) return el("p", { class: "muted", text: "The model couldn't be read at the end of this run." });
  const wrap = el("div", {});
  wrap.append(el("p", { text: "Revision " + diff.revision[0] + " → " + diff.revision[1] + " · " + diff.added.length + " added, " + diff.removed.length + " removed, " + diff.changed.length + " changed, " + diff.unchanged + " unchanged" + (diff.settings_changed ? " · settings changed" : "") + (diff.connections_changed ? " · connections changed" : "") }));
  for (const part of ["added", "removed", "changed"]) {
    if (!diff[part].length) continue;
    const table = el("table", {}, el("tr", {}, el("th", { text: "Kind" }), el("th", { text: "Name" }), el("th", { text: "Id" })));
    for (const e of diff[part]) table.append(el("tr", {}, el("td", { text: e.kind }), el("td", { text: e.label }), el("td", { text: e.id })));
    const counts = Object.entries(diff.by_kind[part]).map(([k, n]) => n + " " + k).join(", ");
    const box = el("details", {}, el("summary", { text: part + ": " + counts }), table);
    wrap.append(box);
  }
  return wrap;
}

function show(key) {
  const run = DATA.runs.find((r) => r.key === key); if (!run) return;
  current = key; location.hash = key; drawList();
  const s = run.summary; const view = $("view"); view.replaceChildren();
  const start = run.events.find((e) => e.type === "run_start") || {}; const req = start.request || {};
  view.append(el("h1", { text: key + " · " + s.agent.name }), el("div", {}, ...badges(s, run.checks)),
    el("div", { class: "muted", text: [s.request.task, s.request.discipline, s.request.clarity, "model " + s.request.model + (s.request.setup_script ? " + " + s.request.setup_script : ""), secs(s.wall_ms) + " in all"].join(" · ") }));
  view.append(el("h2", { text: "Request" }), component("card-template", s.request.text, "request"));
  const about = el("details", {}, el("summary", { text: "What the request set says about it (not shown to the agent)" }));
  for (const field of ["expected_outcome", "applies_edit", "elements", "shortcut", "known_wrong", "notes"]) if (req[field] !== undefined && req[field] !== "") about.append(el("h3", { text: field }), el("pre", { text: pretty(req[field]) }));
  view.append(about);
  if (s.harness_fault) view.append(el("h2", { text: "Harness fault" }), component("card-template", "The runner failed at " + s.harness_fault.stage + ": " + s.harness_fault.message));
  if (s.environment && s.environment.source === "agent_service") view.append(el("h2", { text: "Environment" }), component("card-template", s.environment.message + ". This run's outcome isn't the agent's; run it again."));
  else if (s.environment) view.append(el("h2", { text: "Environment" }), component("card-template", "The script runner didn't start for call #" + s.environment.seq + " (" + s.environment.tool + "), so this run's outcome isn't the agent's" + (s.attribution_rederived ? " (read from the trace; the saved summary predates this attribution)" : "") + ": " + s.environment.message));

  view.append(el("h2", { text: "What happened, in order" }));
  const ends = new Map(run.events.filter((e) => e.type === "tool_call_end").map((e) => [e.call_id, e]));
  for (const e of run.events) {
    if (e.type === "tool_call_start") view.append(callBlock(e, ends.get(e.call_id)));
    else if (e.type === "tool_call_end" || e.type === "run_start" || e.type === "run_end") continue;
    else if (e.type === "mcp") view.append(el("div", { class: "line", text: secs(e.t_ms) + "  " + (e.dir === "in" ? "agent → server" : "server → agent") + "  " + (e.method || ("answer to " + (e.answers || "?"))) }));
    else if (e.type === "agent_start") { const d = el("details", {}, el("summary", { text: secs(e.t_ms) + "  agent started" })); d.append(el("pre", { text: e.command })); view.append(d); }
    else if (e.type === "agent_exit") view.append(el("div", { class: "line", text: secs(e.t_ms) + "  agent stopped: " + (e.timed_out ? "stopped at the time limit" : e.spawn_error ? "couldn't start: " + e.spawn_error : "exit " + e.code) }));
    else if (e.type === "harness_fault") { const d = el("details", {}, el("summary", { text: secs(e.t_ms) + "  harness fault at " + e.stage })); d.append(el("pre", { text: e.message })); view.append(d); }
    else view.append(el("div", { class: "line", text: secs(e.t_ms) + "  " + e.type.replace(/_/g, " ") + (e.message ? ": " + e.message : "") }));
  }

  view.append(el("h2", { text: "Final reply" }), s.reply.text.trim() ? el("pre", { text: s.reply.text }) : el("p", { class: "muted", text: "The agent replied nothing." }));
  if (s.usage) view.append(el("div", { class: "muted", text: "Reported by the agent: " + JSON.stringify(s.usage) }));
  view.append(el("h2", { text: "Model before and after" }), diffTable(s.model.diff));
  if (run.checks) {
    const box = el("details", {}, el("summary", { text: "Mechanical checks (diagnostic, from " + run.checks.checks_from + "): " + run.checks.verdict + ", " + run.checks.counts.pass + " pass, " + run.checks.counts.fail + " fail, " + run.checks.counts.unchecked + " unchecked" }));
    const table = el("table", {}, el("tr", {}, el("th", { text: "Check" }), el("th", { text: "Result" }), el("th", { text: "Why" }), el("th", { text: "Text" })));
    for (const i of run.checks.items) table.append(el("tr", {}, el("td", { text: i.id }), el("td", { text: i.status }), el("td", { text: i.reason }), el("td", { text: i.text })));
    box.append(table);
    view.append(el("h2", { text: "Checks" }), box);
  }
  if (run.stderr_tail.trim()) { const d = el("details", {}, el("summary", { text: "Agent's error output (the end of it)" })); d.append(el("pre", { text: run.stderr_tail })); view.append(d); }

  const area = component("note-template");
  area.value = notes[key] ? notes[key].note : "";
  const state = el("span", { class: "saved muted", text: "" });
  let timer = null;
  area.oninput = () => { notes[key] = { note: area.value, updated_at: new Date().toISOString() }; state.textContent = "…"; clearTimeout(timer); timer = setTimeout(() => save(state), 500); };
  view.append(el("h2", { text: "Your note" }), area, state);
  view.scrollTop = 0;
}

function notesFile() { return { schema: "mutinybench.notes/1", run_id: RUN_ID, notes }; }

async function save(state) {
  try { localStorage.setItem(STORE, JSON.stringify(notes)); } catch (e) { /* private window: the file or the download still works */ }
  if (SERVED) {
    try {
      const res = await fetch("notes.json", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(notesFile()) });
      state.textContent = res.ok ? "Saved to notes.json in the run folder." : "Not saved: the reader's server answered " + res.status + ". Use Download notes.json.";
    } catch (e) { state.textContent = "Not saved: the reader's server isn't running. Use Download notes.json, or start it again."; }
  } else state.textContent = "Kept in this browser. Press Download notes.json to save a file.";
  drawList();
}

async function load() {
  try { notes = JSON.parse(localStorage.getItem(STORE) || "{}"); } catch (e) { notes = {}; }
  if (SERVED) { try { const res = await fetch("notes.json"); if (res.ok) { const file = await res.json(); if (file && file.notes) notes = file.notes; } } catch (e) { /* no notes yet */ } }
}

$("download").onclick = () => { const a = el("a", { href: URL.createObjectURL(new Blob([JSON.stringify(notesFile(), null, 2)], { type: "application/json" })), download: "notes.json" }); a.click(); };
$("upload").onchange = async (e) => { const file = e.target.files[0]; if (!file) return; try { const parsed = JSON.parse(await file.text()); if (parsed && parsed.notes) { notes = Object.assign({}, notes, parsed.notes); await save($("where")); if (current) show(current); } } catch (err) { $("where").textContent = "That file isn't a notes.json."; } };
$("scheme").onclick = () => { const root = document.documentElement; const order = ["system", "light", "dark"]; const next = order[(order.indexOf(root.dataset.mutinyScheme) + 1) % 3]; root.dataset.mutinyScheme = next; $("scheme").textContent = "Theme: " + next; };
for (const id of ["q", "flag", "task"]) $(id).oninput = drawList;
for (const task of [...new Set(DATA.runs.map((r) => r.summary.request.task))].sort()) $("task").append(el("option", { value: task, text: task }));
$("title").textContent = "MutinyBench traces · " + RUN_ID;
$("where").textContent = SERVED ? "Notes are saved to notes.json in the run folder." : "Opened as a file: notes stay in this browser until you download them.";
load().then(() => { drawList(); const first = decodeURIComponent(location.hash.slice(1)); show(DATA.runs.some((r) => r.key === first) ? first : (DATA.runs[0] ? DATA.runs[0].key : "")); });
`;

export function readerHtml(data: ReaderData): string {
  // "<" so the data cannot close the script tag; the two Unicode line separators so the page parses everywhere.
  const risky = new RegExp(`[<${String.fromCharCode(0x2028, 0x2029)}]`, "g");
  const json = JSON.stringify(data).replace(risky, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const flags: readonly [string, string][] = [
    ["", "Any outcome"],
    ["applied", "Applied a change"],
    ["not-applied", "Applied nothing"],
    ["changed", "Model changed"],
    ["unchanged", "Model unchanged"],
    ["replied", "Replied"],
    ["no-reply", "No reply"],
    ["no-tools", "Called no tool"],
    ["tool-errors", "Had a tool error"],
    ["timeout", "Stopped at the time limit"],
    ["exit-nonzero", "Agent exited with an error"],
    ["agent", "Ended by the agent"],
    ["environment", "Environment (script runner didn't start, or the model service stopped the agent)"],
    ["fault", "Harness fault"],
    ["checks-fail", "Checks: a check failed"],
    ["checks-pass", "Checks: every read check passed"],
    ["checks-unchecked", "Checks: nothing checkable"],
    ["noted", "Has a note"],
    ["not-noted", "No note yet"],
  ];
  const render = (element: ReactElement) => renderToStaticMarkup(element);
  const option = ([value, label]: readonly [string, string]) => createElement("option", { key: value, value }, label);
  return `<!doctype html>
<html lang="en" data-mutiny-scheme="system">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MutinyBench traces</title>
<style>${themeStyleSheet()}${STYLE}</style>
</head>
<body>
<header>
  <h1 id="title">MutinyBench traces</h1>
  <span class="muted" id="count"></span>
  <span class="grow"></span>
  <span class="muted" id="where"></span>
  ${render(createElement(Button, { id: "download", type: "button", variant: "outline" }, "Download notes.json"))}
  ${render(createElement(Label, { htmlFor: "upload" }, "Load notes ", createElement(Input, { id: "upload", type: "file", accept: "application/json" })))}
  ${render(createElement(Button, { id: "scheme", type: "button", variant: "outline" }, "Theme: system"))}
</header>
<main>
  <nav aria-label="Traces">
    <div class="filters">
      ${render(createElement(Input, { id: "q", type: "search", placeholder: "Filter by id, request, or model", "aria-label": "Filter traces" }))}
      ${render(createElement(NativeSelect, { id: "flag", "aria-label": "Filter by what happened" }, flags.map(option)))}
      ${render(createElement(NativeSelect, { id: "task", "aria-label": "Filter by task" }, option(["", "Any task"])))}
    </div>
    <ul id="list"></ul>
  </nav>
  <article id="view"></article>
</main>
<template id="badge-template">${render(createElement(Badge, { className: "badge", variant: "outline" }))}</template>
<template id="card-template">${render(createElement(Card, { className: "card" }))}</template>
<template id="note-template">${render(createElement(Textarea, { id: "note", "aria-label": "Your note", placeholder: "What did you see in this trace?" }))}</template>
<script type="application/json" id="data">${json}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

/** How many runs each attribution has, as `report` prints it. */
export function attributionLine(data: ReaderData): string {
  const count = (a: string) => data.runs.filter((r) => r.summary.attribution === a).length;
  const rederived = data.runs.filter((r) => r.summary.attribution_rederived).length;
  return (
    `${data.runs.length} runs: ${count("agent")} ended by the agent, ${count("timeout")} at the time limit, ` +
    `${count("environment")} attributed to the environment (a script call found the script runner didn't start, or the agent's model service stopped it${rederived > 0 ? `; ${rederived} of them read from traces written before this attribution` : ""}), ` +
    `${count("harness_fault")} harness faults.`
  );
}

/** Writes `index.json` (every summary) and `reader.html` into a run folder; returns the reader's path. */
export function writeReader(runDir: string): string {
  const data = readerData(runDir);
  writeFileSync(path.join(runDir, "index.json"), `${JSON.stringify(data.runs.map((r) => r.summary), null, 1)}\n`);
  const file = path.join(runDir, "reader.html");
  writeFileSync(file, readerHtml(data));
  return file;
}

const MAX_NOTES_BYTES = 8 * 1024 * 1024;

/** Checks a notes file sent by the page. Returns the text to write, or the problem in words. */
export function checkedNotes(body: string): { readonly text: string } | { readonly problem: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { problem: "The notes aren't JSON." };
  }
  const file = parsed as { schema?: unknown; run_id?: unknown; notes?: unknown };
  if (!file || typeof file !== "object" || file.schema !== NOTES_SCHEMA || !file.notes || typeof file.notes !== "object" || Array.isArray(file.notes)) return { problem: "That isn't a MutinyBench notes file." };
  const notes: Record<string, { note: string; updated_at: string }> = {};
  for (const [key, value] of Object.entries(file.notes as Record<string, unknown>)) {
    const v = value as { note?: unknown; updated_at?: unknown } | null;
    if (!/^[A-Za-z0-9._-]+\/\d+$/.test(key) || !v || typeof v.note !== "string") return { problem: `The note for "${key}" isn't a note.` };
    if (v.note.trim() !== "") notes[key] = { note: v.note, updated_at: typeof v.updated_at === "string" ? v.updated_at : "" };
  }
  return { text: `${JSON.stringify({ schema: NOTES_SCHEMA, run_id: String(file.run_id ?? ""), notes }, null, 2)}\n` };
}

/** Serves a run's reader on this computer only and saves notes to `notes.json` in the run folder. */
export async function serveReader(runDir: string, port: number): Promise<{ readonly url: string; close(): Promise<void> }> {
  const notesFile = path.join(runDir, "notes.json");
  const server = createServer((req, res) => {
    const send = (status: number, type: string, body: string) => res.writeHead(status, { "content-type": type, "cache-control": "no-store" }).end(body);
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (host !== "127.0.0.1" && host !== "localhost") return send(403, "text/plain", "This reader answers on this computer only.");
    const url = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && (url === "/" || url === "/reader.html")) {
      try {
        return send(200, "text/html; charset=utf-8", readerHtml(readerData(runDir)));
      } catch (error) {
        return send(500, "text/plain; charset=utf-8", error instanceof Error ? error.message : "The run could not be read.");
      }
    }
    if (req.method === "GET" && url === "/notes.json") return existsSync(notesFile) ? send(200, "application/json", readFileSync(notesFile, "utf8")) : send(404, "application/json", "{}");
    if (req.method === "PUT" && url === "/notes.json") {
      if (!(req.headers["content-type"] ?? "").startsWith("application/json")) return send(415, "text/plain", "Send the notes as application/json.");
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_NOTES_BYTES) req.destroy();
        else chunks.push(chunk);
      });
      req.on("end", () => {
        const checked = checkedNotes(Buffer.concat(chunks).toString("utf8"));
        if ("problem" in checked) return send(400, "text/plain", checked.problem);
        writeFileSync(`${notesFile}.tmp`, checked.text);
        renameSync(`${notesFile}.tmp`, notesFile);
        return send(200, "application/json", "{}");
      });
      return undefined;
    }
    return send(404, "text/plain", "Not found.");
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const { port: bound } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${bound}/`, close: () => new Promise((resolve) => server.close(() => resolve())) };
}
