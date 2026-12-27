/** @jest-environment node */
/**
 * Nothing in the repository says that work needs, awaits or had a licensed
 * review. Git history is public and permanent, so that wording can become a
 * liability for a real person. See "Engineering review is a courtesy" in
 * CONTRIBUTING.md. Say what was checked, what wasn't and what to compare it with.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..", "..");
/** The rule itself, and this test. */
const EXEMPT = new Set(["AGENTS.md", "CONTRIBUTING.md", "tools/docs/__tests__/review-is-a-courtesy.test.ts"]);
const WHO = String.raw`licen[sc]ed\s+(?:[a-z]+(?:[/ -][a-z]+)?\s+)?`;
const WORDING = [
  new RegExp(String.raw`\b(?:needs?|needing|requires?|requiring|awaits?|awaiting|pending|until)\s+(?:a\s+)?${WHO}review`, "gi"),
  new RegExp(String.raw`\b${WHO}(?:engineer|professional|architect|reviewer)\s+(?:must|has|have|still|reviews?|reviewed|checks?|checked|confirms?|confirmed|approves?|approved)\b`, "gi"),
  new RegExp(String.raw`\b(?:reviewed|review|checked|verified|approved)\s+by\s+(?:a\s+)?(?:${WHO}(?:engineer|professional|architect)|PE)\b`, "gi"),
];
/** A comment or paragraph wraps, so its line breaks and comment marks read as spaces. */
const flat = (text: string) => text.replace(/\s*\n\s*(?:\*(?!\/)|\/\/|#|>)?\s*/g, " ");
const found = (text: string) => WORDING.flatMap((w) => flat(text).match(w) ?? []);

it("recognises the wording, wrapped or not", () => {
  for (const text of ["Needs licensed review.", "needs licensed civil/traffic review", "pending licensed review", "A licensed structural engineer has not reviewed it", " * Needs\n * licensed review", "requires review by a licensed civil engineer"]) expect([text, found(text).length]).toEqual([text, 1]);
  for (const text of ["requested licensed review", "Licensed under the Apache License", "Screening check. Compare it with the manufacturer's selection."]) expect(found(text)).toEqual([]);
});

it("is nowhere in the repository", () => {
  const files = execFileSync("git", ["grep", "-lIiE", "licen[sc]ed|by a PE", "--", "*.ts", "*.tsx", "*.js", "*.mjs", "*.md", "*.yml", "*.yaml", "*.json", "*.txt"], { cwd: ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).split("\n").filter((f) => f && !EXEMPT.has(f));
  const hits = files.flatMap((file) => found(readFileSync(join(ROOT, file), "utf8")).map((words) => `${file}: ${words}`));
  expect(hits).toEqual([]);
});
