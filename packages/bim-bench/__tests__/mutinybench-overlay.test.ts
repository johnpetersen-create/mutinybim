/**
 * @jest-environment node
 *
 * IDEA-409: repaired cases ship as an overlay (a set given to `check
 * --requests` whose lines replace the bank's by id), and every score names
 * both the bank's digest and the overlay's, so a score made with the overlay
 * stays apart from one made with the bank alone.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { scoreRunFolder, scoreSources, scoreSourcesLine } from "../src/check-run";

const BANK = { external: false, file: "tools/mutinybench/requests/requests.v3.jsonl", sha256: "b".repeat(64), count: 80 };
const REQUEST = { id: "QA-01", task: "question", request: "Reply ok", model: "empty", setup_script: null, check_positive: [{ on: "reply", any: ["done"] }] };
const REPAIRED = { ...REQUEST, check_positive: [{ on: "reply", any: ["ok"] }] };

function runFolder(): string {
  const runDir = mkdtempSync(path.join(os.tmpdir(), "mutinybench-overlay-"));
  const dir = path.join(runDir, "QA-01", "1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "trace.jsonl"), `${JSON.stringify({ type: "run_start", run_id: "r", request_id: "QA-01", rep: 1, request: REQUEST })}\n`);
  writeFileSync(path.join(dir, "summary.json"), JSON.stringify({ run_id: "r", request_id: "QA-01", rep: 1, attribution: "agent",
    request: { model: "empty", setup_script: null }, model: { diff: null }, reply: { text: "ok" } }));
  return runDir;
}

const manifest = { agent_name: "someone", agent_builtin: false, request_set: BANK };

describe("bench overlay hash in every score", () => {
  test("with no overlay, the score names the bank's hash and says there is no overlay", () => {
    const runDir = runFolder();
    try {
      const out = scoreRunFolder(runDir, manifest, null);
      expect(out.lines[0]).toBe(`Checked against bank tools/mutinybench/requests/requests.v3.jsonl (sha256 ${"b".repeat(12)}, 80 requests) and no overlay.`);
      const passK = JSON.parse(readFileSync(path.join(runDir, "pass_k.json"), "utf8"));
      expect(passK.sources).toEqual({ bank: { name: BANK.file, digest: `sha256:${BANK.sha256}`, count: 80 }, overlay: null });
      const checks = JSON.parse(readFileSync(path.join(runDir, "QA-01", "1", "checks.json"), "utf8"));
      expect(checks).toMatchObject({ checks_from: "trace", verdict: "fail" });
      expect(checks).not.toHaveProperty("checks_from_digest");
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });

  test("with an overlay, the score records its hash beside the bank's, and the runs it replaced", () => {
    const runDir = runFolder();
    try {
      const text = `${JSON.stringify(REPAIRED)}\n${JSON.stringify({ ...REQUEST, id: "QA-99" })}\n`;
      const sha = createHash("sha384").update(text).digest("hex");
      const out = scoreRunFolder(runDir, manifest, { text: Buffer.from(text), name: "requests/overlay-2026-12-08.jsonl" });
      expect(out.lines[0]).toBe(`Checked against bank ${BANK.file} (sha256 ${"b".repeat(12)}, 80 requests) and overlay requests/overlay-2026-12-08.jsonl (sha384 ${sha.slice(0, 12)}, 2 requests, 1 of them in these runs).`);
      const passK = JSON.parse(readFileSync(path.join(runDir, "pass_k.json"), "utf8"));
      expect(passK.sources).toEqual({
        bank: { name: BANK.file, digest: `sha256:${BANK.sha256}`, count: 80 },
        overlay: { name: "requests/overlay-2026-12-08.jsonl", digest: `sha384:${sha}`, count: 2, replaced: 1 },
      });
      const checks = JSON.parse(readFileSync(path.join(runDir, "QA-01", "1", "checks.json"), "utf8"));
      expect(checks).toMatchObject({ checks_from: "requests/overlay-2026-12-08.jsonl", checks_from_digest: `sha384:${sha}`, verdict: "pass" });
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });

  test("validates the bank identity before overwriting either score", () => {
    const runDir = runFolder();
    try {
      const file = path.join(runDir, "pass_k.json");
      const checks = path.join(runDir, "QA-01", "1", "checks.json");
      const old = { ...manifest, request_set: undefined, request_set_sha256: BANK.sha256 };
      expect(scoreRunFolder(runDir, old, null).sources.bank.digest).toBe(`sha256:${BANK.sha256}`);
      const before = [file, checks].map((p) => readFileSync(p, "utf8"));
      const overlay = { name: "repair", text: JSON.stringify(REPAIRED) };
      for (const hash of ["a".repeat(64), "truncated"]) {
        expect(() => scoreRunFolder(runDir, { ...manifest, request_set_sha256: hash }, overlay)).toThrow(/bank hash/);
      }
      // Stored JSON can hold anything: a field check reads that isn't its type stops grading, naming the field.
      expect(() => scoreRunFolder(runDir, { ...manifest, request_set: { ...BANK, file: { path: "x" } } }, overlay)).toThrow(/request_set\.file/);
      expect(() => scoreRunFolder(runDir, { ...manifest, request_set: { ...BANK, count: "80" } }, overlay)).toThrow(/request_set\.count/);
      expect(() => scoreRunFolder(runDir, { ...manifest, planned_reps: { "QA-01": "2" } }, overlay)).toThrow(/planned_reps/);
      expect(() => scoreRunFolder(runDir, { agent_builtin: false }, overlay)).toThrow(/agent_name/);
      expect(() => scoreRunFolder(runDir, manifest, { ...overlay, text: overlay.text + "\n" + overlay.text })).toThrow(/twice/);
      expect([file, checks].map((p) => readFileSync(p, "utf8"))).toEqual(before);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });

  test("regrading hashes exact bytes and clears overlay metadata on return to the trace", () => {
    const runDir = runFolder();
    try {
      const sources = ["\n", "\r\n"].map((ending) => {
        const text = Buffer.from(JSON.stringify(REPAIRED) + ending);
        const result = scoreRunFolder(runDir, manifest, { name: "repair", text });
        expect(result.sources.overlay?.digest).toBe(`sha384:${createHash("sha384").update(text).digest("hex")}`);
        return result.sources.overlay?.digest;
      });
      expect(sources[0]).not.toBe(sources[1]);
      scoreRunFolder(runDir, manifest, null);
      const checks = JSON.parse(readFileSync(path.join(runDir, "QA-01", "1", "checks.json"), "utf8"));
      expect(checks).toMatchObject({ checks_from: "trace", verdict: "fail" });
      expect(checks).not.toHaveProperty("checks_from_digest");
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });

  test("a manifest that didn't record the bank's hash says so, never a made-up one", () => {
    const s = scoreSources(undefined, null, []);
    expect(s.bank).toEqual({ name: "request set not recorded in the manifest", digest: null, count: null });
    expect(scoreSourcesLine(s)).toBe("Checked against bank request set not recorded in the manifest (hash not recorded) and no overlay.");
    expect(scoreSources({ label: "holdout 2027-01", sha256: "c".repeat(64), count: 5 }, null, []).bank.name).toBe("holdout 2027-01");
  });
});
