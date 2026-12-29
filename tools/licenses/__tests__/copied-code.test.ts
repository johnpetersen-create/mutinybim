/**
 * @jest-environment node
 *
 * Code copied from outside projects is recorded in tools/licenses/copied-code.json
 * with its source, license, notice and sha384 digest, and COPIED_CODE.md is
 * generated from it (issue 3531). The check finds unrecorded copies, edits with
 * no note, licenses that are not allowed and missing notices.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkCopiedCode, digestOf, LEDGER, licenseProblem, RECORD, recordCopiedFile } from "../copied-code.mjs";

const SCRIPT = resolve(__dirname, "../copied-code.mjs");
const MIT = "MIT License\n\nCopyright (c) 2023 Someone\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n";

let root: string;
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const record = (value: unknown) => put(RECORD, JSON.stringify(value, null, 2));
const read = () => JSON.parse(readFileSync(join(root, RECORD), "utf8"));
const check = () => checkCopiedCode(root).problems as string[];

/** One copied file beside its notice, one of our own in the same folder, and the generated ledger. */
function cleanRepo(license = "MIT") {
  put("lib/ui/LICENSE-up.md", MIT);
  put("lib/ui/button.tsx", "export const Button = 1;\r\n");
  put("lib/ui/ours.tsx", "export const Ours = 1;\n");
  put("lib/other.ts", "export const other = 1;\n");
  record({
    sources: { up: { project: "Upstream UI", repository: "https://example.com/up", license } },
    files: [{ path: "lib/ui/button.tsx", source: "up", revision: "a".repeat(40), upstream: ["ui/button.tsx"], notice: "lib/ui/LICENSE-up.md", sha384: digestOf(join(root, "lib/ui/button.tsx")), changed: "" }],
    own: [{ path: "lib/ui/ours.tsx", why: "We wrote it." }],
  });
  checkCopiedCode(root, { write: true });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "copied-code-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("a recorded copy with its notice and an up-to-date ledger passes", () => {
  cleanRepo();
  expect(check()).toEqual([]);
  const ledger = readFileSync(join(root, LEDGER), "utf8");
  expect(ledger).toContain("| lib/ui/button.tsx | ui/button.tsx | " + "a".repeat(40) + " | lib/ui/LICENSE-up.md | yes | nothing |");
  expect(ledger).toContain("| lib/ui/ours.tsx | We wrote it. |");
});

test("a digest reads CRLF as LF, so Windows and CI agree", () => {
  put("a.ts", "x\r\ny\r\n");
  put("b.ts", "x\ny\n");
  expect(digestOf(join(root, "a.ts"))).toBe(digestOf(join(root, "b.ts")));
  expect(digestOf(join(root, "a.ts"))).toMatch(/^[0-9a-f]{96}$/);
});

test("a code file in a folder with a LICENSE-<project> notice needs an entry", () => {
  cleanRepo();
  put("lib/ui/select.tsx", "export const Select = 1;\n");
  expect(check()).toEqual([expect.stringContaining("lib/ui/select.tsx has no entry")]);
});

test("a code file with a copied-code header needs an entry, wherever it is", () => {
  cleanRepo();
  put("lib/deep/vector.ts", "// SPDX-License-Identifier: MIT\n// copied-code: test vectors from Upstream UI\nexport const v = [];\n");
  expect(check()).toEqual([expect.stringContaining("lib/deep/vector.ts has no entry")]);
});

test("a data license without an extension, a font notice or prose that mentions the marker does not mark code", () => {
  cleanRepo();
  put("bench/LICENSE-DATA", "Open data.");
  put("bench/run.ts", "export {};\n");
  put("fonts/LICENSE-Font.txt", "SIL Open Font License");
  put("fonts/Font.ttf", "binary");
  put("lib/doc.ts", "const text = \"// copied-code: not a header\";\n");
  expect(check()).toEqual([]);
});

test("an edited copy fails until its changed note says what changed", () => {
  cleanRepo();
  put("lib/ui/button.tsx", "export const Button = 2;\n");
  checkCopiedCode(root, { write: true });
  expect(check()).toEqual([expect.stringContaining("lib/ui/button.tsx no longer matches its recorded sha384 digest")]);
  const r = read();
  r.files[0].changed = "Reads our theme variables.";
  record(r);
  checkCopiedCode(root, { write: true });
  expect(check()).toEqual([]);
  expect(readFileSync(join(root, LEDGER), "utf8")).toContain("| no | Reads our theme variables. |");
});

test("only licenses on the allow list pass; copyleft, file-level copyleft and noncommercial fail", () => {
  expect(licenseProblem("MIT")).toBeUndefined();
  expect(licenseProblem("Apache-2.0 OR MIT")).toBeUndefined();
  expect(licenseProblem("MPL-2.0")).toMatch(/file-level copyleft/);
  expect(licenseProblem("GPL-3.0-only")).toMatch(/copyleft/);
  expect(licenseProblem("CC-BY-NC-4.0")).toMatch(/noncommercial/);
  expect(licenseProblem("BUSL-1.1")).toMatch(/source-available/);
  expect(licenseProblem("CC-BY-4.0")).toMatch(/not on the allow list/);
  cleanRepo("MPL-2.0");
  expect(check()).toEqual(expect.arrayContaining([expect.stringContaining('source "up" (Upstream UI): MPL-2.0 is file-level copyleft')]));
});

test("the notice must exist, sit beside the code or in NOTICE, and hold the license text", () => {
  cleanRepo();
  put("lib/ui/LICENSE-up.md", "Upstream UI, MIT.");
  expect(check()).toEqual([expect.stringContaining("does not hold the MIT license text")]);
  const r = read();
  r.files[0].notice = "elsewhere/LICENSE-up.md";
  record(r);
  put("elsewhere/LICENSE-up.md", MIT);
  checkCopiedCode(root, { write: true });
  expect(check()).toEqual([expect.stringContaining("must be in the same folder, a parent folder, or NOTICE")]);
  r.files[0].notice = "NOTICE";
  record(r);
  expect(check()).toEqual(expect.arrayContaining([expect.stringContaining("its notice NOTICE is missing")]));
  put("NOTICE", `Upstream UI\n${MIT}`);
  checkCopiedCode(root, { write: true });
  expect(check()).toEqual([]);
});

test("entries for files that are gone, and own entries outside copied folders, fail", () => {
  cleanRepo();
  const r = read();
  r.own.push({ path: "lib/other.ts", why: "Ours." }, { path: "lib/ui/gone.tsx", why: "Ours." });
  r.files.push({ ...r.files[0], path: "lib/ui/old.tsx" });
  record(r);
  checkCopiedCode(root, { write: true });
  expect(check()).toEqual(expect.arrayContaining([
    expect.stringContaining("lib/ui/old.tsx is recorded as copied code but is gone"),
    expect.stringContaining("lib/other.ts is listed as our own file but is not in a folder of copied code"),
    expect.stringContaining("lib/ui/gone.tsx is listed as our own file but is gone"),
  ]));
});

test("an out-of-date ledger fails", () => {
  cleanRepo();
  put(LEDGER, "# edited by hand\n");
  expect(check()).toEqual([expect.stringContaining(`${LEDGER} is out of date`)]);
});

test("a damaged record is reported and never overwritten", () => {
  cleanRepo();
  put(RECORD, "{ not json");
  expect(check()).toEqual([expect.stringContaining("is not valid JSON")]);
  expect(() => recordCopiedFile(root, { file: "lib/ui/button.tsx", source: "up", revision: "b".repeat(40), upstream: "ui/button.tsx", notice: "lib/ui/LICENSE-up.md" })).toThrow(/damaged/);
  expect(readFileSync(join(root, RECORD), "utf8")).toBe("{ not json");
  record({ sources: {}, files: [{ path: "x.ts", source: "up", revision: "main", upstream: [], notice: "", sha384: "md5", changed: "", extra: 1 }], own: [] });
  expect(check()).toEqual(expect.arrayContaining([
    expect.stringContaining('needs "revision"'),
    expect.stringContaining('needs "upstream"'),
    expect.stringContaining('needs "sha384"'),
    expect.stringContaining('unknown field "extra"'),
  ]));
});

test("--record adds a copy with its digest and rewrites the ledger; the command line exits 1 on a problem", () => {
  cleanRepo();
  put("lib/ui/select.tsx", "export const Select = 1;\n");
  const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, "--root", root, ...args], { encoding: "utf8" });
  expect(run().status).toBe(1);
  const bad = run("--record", "lib/ui/select.tsx", "--source", "up", "--revision", "unrecorded", "--upstream", "ui/select.tsx", "--notice", "lib/ui/LICENSE-up.md");
  expect(bad.status).toBe(1);
  expect(bad.stderr).toContain("--revision must be the upstream commit");
  const ok = run("--record", "lib/ui/select.tsx", "--source", "up", "--revision", "up-ui@1.2.3", "--upstream", "ui/select.tsx", "--notice", "lib/ui/LICENSE-up.md");
  expect(ok.stderr).toBe("");
  expect(ok.status).toBe(0);
  const entry = read().files.find((f: { path: string }) => f.path === "lib/ui/select.tsx");
  expect(entry).toEqual({ path: "lib/ui/select.tsx", source: "up", revision: "up-ui@1.2.3", upstream: ["ui/select.tsx"], notice: "lib/ui/LICENSE-up.md", sha384: digestOf(join(root, "lib/ui/select.tsx")), changed: "" });
  expect(readFileSync(join(root, LEDGER), "utf8")).toContain("| lib/ui/select.tsx | ui/select.tsx | up-ui@1.2.3 |");
  expect(run("--record", "lib/ui/select.tsx", "--source", "nobody", "--revision", "up-ui@1.2.3", "--upstream", "x", "--notice", "lib/ui/LICENSE-up.md").stderr).toContain("--source must be one of the record's sources");
});

test("this repository's copied code is all recorded and COPIED_CODE.md is current", () => {
  const repo = resolve(__dirname, "../../..");
  expect(existsSync(join(repo, RECORD))).toBe(true);
  expect(checkCopiedCode(repo).problems).toEqual([]);
});

test("copied code cannot use an alternative to bypass a required file-level license", () => {
  expect(licenseProblem("(MIT OR Apache-2.0) AND MPL-2.0")).toMatch(/file-level copyleft/);
  expect(licenseProblem("MIT OR (Apache-2.0 AND MPL-2.0)")).toBeUndefined();
  for (const expression of ["MIT OR", "MIT OR ()", "(MIT", "MIT WITH unknown", "MIT OR (ISC AND)"]) {
    expect(licenseProblem(expression)).toBeDefined();
  }
});

test.each(["MIT AND Apache-2.0", "(MIT AND Apache-2.0) OR ISC"])("the notice must cover one complete choice for %s", (expression) => {
  cleanRepo(expression);
  expect(check()).toEqual([expect.stringContaining("does not hold")]);
  put("lib/ui/LICENSE-up.md", MIT + "\nApache License\n");
  expect(check()).toEqual([]);
});

test("a complete alternative needs no text for an unused choice", () => {
  cleanRepo("MIT OR (Apache-2.0 AND ISC)");
  expect(check()).toEqual([]);
});
