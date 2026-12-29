#!/usr/bin/env node
/**
 * Code copied into this repository from outside projects, and its check.
 *
 *   node tools/licenses/copied-code.mjs              # check (also part of `npm run licenses`)
 *   node tools/licenses/copied-code.mjs --write      # also rewrite COPIED_CODE.md
 *   node tools/licenses/copied-code.mjs --record FILE --source ID --revision REV --upstream PATH[,PATH] --notice FILE
 *   node tools/licenses/copied-code.mjs --root DIR   # check another checkout
 *
 * The record is tools/licenses/copied-code.json. `--record` adds or replaces one
 * file's entry with the sha384 digest of the file as it is now, and an empty
 * "changed" note. COPIED_CODE.md is generated from the record; never edit it by
 * hand. Ideas and prior-art links need no entry: only copied or adapted code.
 *
 * The check fails when:
 * - a code file in a folder of copied code (one holding a LICENSE-<project>.md
 *   or .txt notice), or with a copied-code header line in its first ten lines,
 *   has no entry, as copied code or as our own file;
 * - a file's digest no longer matches its entry and its "changed" note is empty;
 * - a source's license is not on the runtime allow list, or is file-level
 *   copyleft, source-available or noncommercial;
 * - the notice is missing, is not beside the code (same folder or a parent) or
 *   in NOTICE, or does not hold the license text;
 * - the record is damaged, names a file that is gone, or COPIED_CODE.md is out of date.
 *
 * A digest is taken over the file with CRLF line endings read as LF, so a
 * Windows checkout gives the same digest as CI.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { COPIED_ALLOWED, COPYLEFT, FILE_LEVEL_COPYLEFT, NOT_OPEN, satisfies } from "./policy.mjs";

export const RECORD = "tools/licenses/copied-code.json";
export const LEDGER = "COPIED_CODE.md";

const CODE = /\.(m?[jt]sx?|cjs|css|scss|less|html?|py|cs|ps1|sh|glsl|wgsl|rs|go|java|kt|c|h|cc|cpp|hpp|swift|sql)$/i;
const NOTICE_FILE = /^LICENSE-.+\.(md|txt)$/i;
const HEADER = /^[ \t]*(?:\/\/|#|\/?\*+|<!--)[ \t]*copied-code:/im;
const SKIP_DIRS = new Set(["node_modules", "dist", "coverage"]);
const HEX40 = /^[0-9a-f]{40}$/;
const PACKAGE_VERSION = /^[^\s@]+@\d[\w.+-]*$/;
const SHA384_HEX = /^[0-9a-f]{96}$/;

/** Words each license's full text contains, so a notice that holds the text can be told apart from a bare mention. */
const LICENSE_TEXT = {
  "MIT": "Permission is hereby granted",
  "MIT-0": "Permission is hereby granted",
  "Apache-2.0": "Apache License",
  "BSD-2-Clause": "Redistribution and use in source and binary forms",
  "BSD-3-Clause": "Redistribution and use in source and binary forms",
  "ISC": "Permission to use, copy, modify, and/or distribute",
  "0BSD": "Permission to use, copy, modify, and/or distribute",
  "Zlib": "This software is provided 'as-is'",
  "CC0-1.0": "CC0",
  "Unlicense": "This is free and unencumbered software",
};

const toPosix = (p) => p.split(path.sep).join("/");
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v) => typeof v === "string" && v.trim() !== "";

/** sha384 (hex) of a file with CRLF read as LF. */
export function digestOf(file) {
  const bytes = fs.readFileSync(file);
  const lf = Buffer.from(bytes.toString("latin1").replace(/\r\n/g, "\n"), "latin1");
  return crypto.createHash("sha384").update(lf).digest("hex");
}

/** A repository-relative path that stays inside the repository. */
const safePath = (p) => isText(p) && !path.isAbsolute(p) && !p.includes("\\") && !p.split("/").includes("..");

function unknownKeys(value, allowed, where, problems) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) problems.push(`${RECORD}: ${where} has an unknown field "${key}"`);
}

/** Reads and checks the record's shape. A damaged record is reported, never replaced. */
export function readRecord(root) {
  const file = path.join(root, RECORD);
  const empty = { sources: {}, files: [], own: [] };
  if (!fs.existsSync(file)) return { record: empty, problems: [], damaged: false };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return { record: empty, problems: [`${RECORD} is not valid JSON: ${err.message}`], damaged: true };
  }
  const problems = [];
  if (!isObject(raw) || !isObject(raw.sources) || !Array.isArray(raw.files) || !Array.isArray(raw.own)) {
    return { record: empty, problems: [`${RECORD} must be an object with "sources" (an object), "files" and "own" (lists)`], damaged: true };
  }
  unknownKeys(raw, ["sources", "files", "own"], "the record", problems);
  for (const [id, s] of Object.entries(raw.sources)) {
    if (!isObject(s) || !isText(s.project) || !isText(s.license) || !(typeof s.repository === "string" && /^https:\/\/\S+$/.test(s.repository))) {
      problems.push(`${RECORD}: source "${id}" needs "project", "repository" (an https link) and "license" (an SPDX id)`);
      continue;
    }
    unknownKeys(s, ["project", "repository", "license"], `source "${id}"`, problems);
  }
  raw.files.forEach((f, i) => {
    const where = isObject(f) && isText(f.path) ? f.path : `files[${i}]`;
    if (!isObject(f)) return problems.push(`${RECORD}: files[${i}] is not an object`);
    unknownKeys(f, ["path", "source", "revision", "upstream", "notice", "sha384", "changed"], where, problems);
    if (!safePath(f.path)) problems.push(`${RECORD}: ${where} needs "path", relative to the repository with / separators`);
    if (!isText(f.source)) problems.push(`${RECORD}: ${where} needs "source"`);
    if (!(typeof f.revision === "string" && (HEX40.test(f.revision) || PACKAGE_VERSION.test(f.revision) || f.revision === "unrecorded"))) {
      problems.push(`${RECORD}: ${where} needs "revision": the upstream commit (40 hex characters), a package@version, or "unrecorded" for a file copied before this record began`);
    }
    if (!Array.isArray(f.upstream) || !f.upstream.length || !f.upstream.every(isText)) problems.push(`${RECORD}: ${where} needs "upstream": the upstream path or paths it came from`);
    if (!safePath(f.notice)) problems.push(`${RECORD}: ${where} needs "notice", relative to the repository`);
    if (!(typeof f.sha384 === "string" && SHA384_HEX.test(f.sha384))) problems.push(`${RECORD}: ${where} needs "sha384": 96 lower-case hex characters`);
    if (typeof f.changed !== "string") problems.push(`${RECORD}: ${where} needs "changed": what changed since it was copied, or "" if nothing`);
  });
  raw.own.forEach((o, i) => {
    if (!isObject(o) || !safePath(o.path) || !isText(o.why)) return problems.push(`${RECORD}: own[${i}] needs "path" and "why"`);
    unknownKeys(o, ["path", "why"], o.path, problems);
  });
  return { record: raw, problems, damaged: problems.length > 0 };
}

/** Why a license fails for copied code, or undefined when it passes. */
export function licenseProblem(license) {
  if (NOT_OPEN.test(license)) return `${license} is source-available or noncommercial`;
  if (COPYLEFT.test(license)) return `${license} is copyleft`;
  const terms = license.replace(/[()]/g, " ").split(/\s+(?:OR|AND)\s+/i).map((t) => t.trim());
  if (terms.some((t) => FILE_LEVEL_COPYLEFT.has(t)) && !satisfies(license, COPIED_ALLOWED)) return `${license} is file-level copyleft: use it only as an unmodified dependency`;
  if (!satisfies(license, COPIED_ALLOWED)) return `${license} is not on the allow list (${[...COPIED_ALLOWED].join(", ")})`;
  return undefined;
}

/** Code files that need an entry: those in a folder holding a LICENSE-<project> notice, and those with a copied-code header. */
export function filesNeedingEntries(root) {
  const found = new Map(); // path -> why
  const visit = (dir, marked) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const here = marked ?? entries.find((e) => e.isFile() && NOTICE_FILE.test(e.name))?.name;
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) visit(path.join(dir, e.name), here);
        continue;
      }
      if (!e.isFile() || !CODE.test(e.name)) continue;
      const abs = path.join(dir, e.name);
      const rel = toPosix(path.relative(root, abs));
      if (here) {
        found.set(rel, `it is in a folder of copied code (${here})`);
        continue;
      }
      const fd = fs.openSync(abs, "r");
      const head = Buffer.alloc(2048);
      const n = fs.readSync(fd, head, 0, head.length, 0);
      fs.closeSync(fd);
      if (HEADER.test(head.toString("utf8", 0, n).split("\n").slice(0, 10).join("\n"))) found.set(rel, "it has a copied-code header");
    }
  };
  visit(root, undefined);
  return found;
}

/** Whether `notice` sits in `file`'s folder or a parent folder, or is the root NOTICE. */
function noticeBeside(file, notice) {
  const dir = path.posix.dirname(notice);
  return notice === "NOTICE" || dir === "." || `${path.posix.dirname(file)}/`.startsWith(`${dir}/`);
}

/** Every problem with the copied code and its record. `write` rewrites COPIED_CODE.md first. */
export function checkCopiedCode(root, { write = false } = {}) {
  const { record, problems, damaged } = readRecord(root);
  const notes = [];
  if (damaged) return { problems, notes, record };

  for (const [id, s] of Object.entries(record.sources)) {
    const why = licenseProblem(s.license);
    if (why) problems.push(`source "${id}" (${s.project}): ${why}`);
  }

  const recorded = new Set();
  for (const f of record.files) {
    if (recorded.has(f.path)) problems.push(`${f.path} is recorded twice`);
    recorded.add(f.path);
    const source = record.sources[f.source];
    if (!source) problems.push(`${f.path}: source "${f.source}" is not in the record's sources`);
    const abs = path.join(root, f.path);
    if (!fs.existsSync(abs)) {
      problems.push(`${f.path} is recorded as copied code but is gone: remove its entry`);
      continue;
    }
    if (digestOf(abs) !== f.sha384 && !f.changed.trim()) problems.push(`${f.path} no longer matches its recorded sha384 digest: say what changed in its "changed" note, or record it again if it was copied again`);
    if (!noticeBeside(f.path, f.notice)) problems.push(`${f.path}: its notice ${f.notice} must be in the same folder, a parent folder, or NOTICE`);
    const noticeAbs = path.join(root, f.notice);
    if (!fs.existsSync(noticeAbs)) problems.push(`${f.path}: its notice ${f.notice} is missing`);
    else if (source) {
      const text = fs.readFileSync(noticeAbs, "utf8");
      const evidenced = new Set([...COPIED_ALLOWED].filter((id) => LICENSE_TEXT[id] && text.includes(LICENSE_TEXT[id])));
      if (!satisfies(source.license, evidenced)) problems.push(`${f.path}: its notice ${f.notice} does not hold the ${source.license} license text`);
    }
    if (f.revision === "unrecorded") notes.push(f.path);
  }

  const own = new Set();
  const needing = filesNeedingEntries(root);
  for (const o of record.own) {
    if (own.has(o.path) || recorded.has(o.path)) problems.push(`${o.path} is recorded twice`);
    own.add(o.path);
    if (!fs.existsSync(path.join(root, o.path))) problems.push(`${o.path} is listed as our own file but is gone: remove its entry`);
    else if (!needing.has(o.path)) problems.push(`${o.path} is listed as our own file but is not in a folder of copied code: remove its entry`);
  }
  for (const [file, why] of needing) {
    if (!recorded.has(file) && !own.has(file)) problems.push(`${file} has no entry in ${RECORD}, but ${why}: record it with --record, or list it under "own" if we wrote it`);
  }

  const doc = renderLedger(root, record);
  const out = path.join(root, LEDGER);
  if (write) fs.writeFileSync(out, doc);
  else if ((record.files.length || record.own.length || fs.existsSync(out)) && (!fs.existsSync(out) || fs.readFileSync(out, "utf8").replace(/\r\n/g, "\n") !== doc)) {
    problems.push(`${LEDGER} is out of date: run npm run licenses:copied -- --write and commit it`);
  }
  return { problems, notes, record };
}

const cell = (s) => String(s).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** COPIED_CODE.md, from the record and the files as they are now. */
export function renderLedger(root, record) {
  const lines = [
    "# Code copied from outside projects",
    "",
    `Generated by \`npm run licenses:copied -- --write\` from \`${RECORD}\`. Do not edit it by hand.`,
    "`npm run licenses` checks it in CI. THIRD_PARTY_LICENSES.md lists the packages npm installs; this file lists code copied into the repository.",
    "Ideas and prior art taken from other projects need no entry: only copied or adapted code.",
    "",
    "Each file's sha384 digest (with LF line endings) was taken when it was recorded. \"Matches\" says whether the file is still the same.",
    "A file that no longer matches must say what changed. A revision of \"unrecorded\" means the file was copied before this record began.",
    "",
  ];
  const ids = Object.keys(record.sources).sort();
  for (const id of ids) {
    const s = record.sources[id];
    const files = record.files.filter((f) => f.source === id).sort((a, b) => a.path.localeCompare(b.path));
    lines.push(`## ${s.project}`, "", `Source: ${s.repository}. License: ${s.license}.`, "");
    if (!files.length) {
      lines.push("No files recorded.", "");
      continue;
    }
    lines.push("| File | Upstream | Revision | Notice | Matches | Changed since it was copied |", "| --- | --- | --- | --- | --- | --- |");
    for (const f of files) {
      const abs = path.join(root, f.path);
      const matches = fs.existsSync(abs) ? (digestOf(abs) === f.sha384 ? "yes" : "no") : "gone";
      lines.push(`| ${cell(f.path)} | ${cell(f.upstream.join(", "))} | ${cell(f.revision)} | ${cell(f.notice)} | ${matches} | ${cell(f.changed || "nothing")} |`);
    }
    lines.push("");
  }
  const own = [...record.own].sort((a, b) => a.path.localeCompare(b.path));
  if (own.length) {
    lines.push("## Our own files in folders of copied code", "", "| File | Why it is ours |", "| --- | --- |");
    for (const o of own) lines.push(`| ${cell(o.path)} | ${cell(o.why)} |`);
    lines.push("");
  }
  return lines.join("\n");
}

/** Adds or replaces one file's entry, digested as it is now. Refuses to touch a damaged record. */
export function recordCopiedFile(root, { file, source, revision, upstream, notice }) {
  const { record, problems, damaged } = readRecord(root);
  if (damaged) throw new Error(`${RECORD} is damaged; fix it by hand first:\n  ${problems.join("\n  ")}`);
  const rel = toPosix(path.relative(root, path.resolve(root, file ?? "")));
  if (!file || !fs.existsSync(path.join(root, rel))) throw new Error(`--record needs a file that exists (got ${file ?? "nothing"})`);
  if (!record.sources[source]) throw new Error(`--source must be one of the record's sources (${Object.keys(record.sources).join(", ") || "none yet"}); adding a source is a change to ${RECORD} for review`);
  if (!(HEX40.test(revision ?? "") || PACKAGE_VERSION.test(revision ?? ""))) throw new Error("--revision must be the upstream commit (40 hex characters) or package@version");
  const paths = (upstream ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (!paths.length) throw new Error("--upstream must name the upstream path or paths");
  const noticeRel = toPosix(path.relative(root, path.resolve(root, notice ?? "")));
  if (!notice || !fs.existsSync(path.join(root, noticeRel))) throw new Error(`--notice needs a notice file that exists (got ${notice ?? "nothing"})`);
  const entry = { path: rel, source, revision, upstream: paths, notice: noticeRel, sha384: digestOf(path.join(root, rel)), changed: "" };
  record.files = [...record.files.filter((f) => f.path !== rel), entry].sort((a, b) => a.path.localeCompare(b.path));
  record.own = record.own.filter((o) => o.path !== rel);
  fs.writeFileSync(path.join(root, RECORD), `${JSON.stringify(record, null, 2)}\n`);
  fs.writeFileSync(path.join(root, LEDGER), renderLedger(root, record));
  return entry;
}

/** Prints the result; returns the exit code. */
export function report(result, log = console.log, error = console.error) {
  const { problems, notes, record } = result;
  log(`[copied-code] ${record.files.length} copied file(s) from ${Object.keys(record.sources).length} source(s), ${record.own.length} of our own beside them`);
  if (notes.length) log(`[copied-code] ${notes.length} file(s) were copied before this record began; their upstream revision is unrecorded`);
  if (problems.length) {
    error(`[copied-code] ${problems.length} problem(s):`);
    for (const p of problems) error(`  ${p}`);
    return 1;
  }
  log("[copied-code] clean");
  return 0;
}

function cli() {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const root = path.resolve(flag("--root") ?? process.cwd());
  if (args.includes("--record")) {
    const entry = recordCopiedFile(root, { file: flag("--record"), source: flag("--source"), revision: flag("--revision"), upstream: flag("--upstream"), notice: flag("--notice") });
    console.log(`[copied-code] recorded ${entry.path} (sha384 ${entry.sha384.slice(0, 16)}...) and rewrote ${LEDGER}`);
  }
  process.exit(report(checkCopiedCode(root, { write: args.includes("--write") })));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    cli();
  } catch (err) {
    console.error(`[copied-code] ${err.message}`);
    process.exit(1);
  }
}
