/** @jest-environment node */
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "../../..");
const workflowPath = path.join(root, ".github/workflows/formal-verification.yml");
const crosscheckPath = path.join(root, ".github/workflows/ifc-export-crosscheck.yml");
const ciPath = path.join(root, ".github/workflows/ci.yml");

const workflow = fs.readFileSync(workflowPath, "utf8");
const crosscheck = fs.readFileSync(crosscheckPath, "utf8");
const ci = fs.readFileSync(ciPath, "utf8");

/** Extract a top-level YAML section (key at column 0 up to the next column-0 key). */
function topSection(text, key) {
  const re = new RegExp(`^${key}:\\n([\\s\\S]*?)(?=^\\S|\\Z)`, "m");
  const match = text.match(re);
  if (!match) throw new Error(`Missing top-level YAML key: ${key}`);
  return match[1];
}

/** Extract all `run:` step shell bodies (single-line and block-scalar `|`). */
function extractRunBlocks(text) {
  const lines = text.split("\n");
  const blocks = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^(\s+)run:\s*(.*)$/);
    if (!match) continue;
    const indent = match[1].length;
    const rest = match[2].trim();
    if (rest && rest !== "|" && rest !== "|-" && rest !== ">" && rest !== ">-") {
      blocks.push(rest);
      continue;
    }
    const body = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const line = lines[j];
      if (line.trim() === "") {
        body.push("");
        continue;
      }
      const lineIndent = line.match(/^(\s*)/)[1].length;
      if (lineIndent <= indent) break;
      body.push(line);
      i = j;
    }
    blocks.push(body.join("\n"));
  }
  return blocks;
}

/** Extract `uses:` action refs mapped to their version/SHA suffix. */
function extractActionUses(text) {
  return [...text.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)].map((match) => match[1]);
}

describe("opt-in formal verification GitHub Actions workflow (#2370)", () => {
  test("triggers exclusively on manual workflow_dispatch with bounded tier and strict_signing inputs", () => {
    expect(workflow).not.toMatch(/\t/);
    const onSection = topSection(workflow, "on");
    const triggerKeys = [...onSection.matchAll(/^  ([a-z_]+):/gm)].map((m) => m[1]);
    expect(triggerKeys).toEqual(["workflow_dispatch"]);

    // Never runs automatically on PRs, pushes, schedules, or merge queues.
    expect(onSection).not.toMatch(/^\s*(pull_request|pull_request_target|push|schedule|merge_group)\s*:/m);

    // Bounded tier choice (quick default, review, full) and strict_signing boolean (false default).
    expect(onSection).toMatch(/^\s{6}tier:\n[\s\S]*?^\s{8}type:\s*choice\n[\s\S]*?^\s{8}options:\n\s{10}-\s*quick\n\s{10}-\s*review\n\s{10}-\s*full\n\s{8}default:\s*quick/m);
    expect(onSection).toMatch(/^\s{6}strict_signing:\n[\s\S]*?^\s{8}type:\s*boolean\n\s{8}default:\s*false/m);
  });

  test("enforces minimal top-level permissions (contents: read only)", () => {
    const permissionsSection = topSection(workflow, "permissions");
    const entries = [...permissionsSection.matchAll(/^  ([a-z-]+):\s*(\S+)/gm)].map((m) => [m[1], m[2]]);
    expect(entries).toEqual([["contents", "read"]]);
    expect(workflow).not.toMatch(/:\s*write\b/);
  });

  test("pins every third-party action to full 40-hex commit SHAs matching repo workflows", () => {
    const uses = extractActionUses(workflow);
    expect(uses.length).toBeGreaterThanOrEqual(3);

    const pinnedByRepo = new Map();
    for (const ref of extractActionUses(crosscheck)) {
      const [repo, sha] = ref.split("@");
      if (/^[0-9a-f]{40}$/.test(sha)) pinnedByRepo.set(repo, sha);
    }

    const ciRepos = new Set(extractActionUses(ci).map((ref) => ref.split("@")[0]));

    for (const ref of uses) {
      const [repo, sha] = ref.split("@");
      expect(sha).toMatch(/^[0-9a-f]{40}$/);
      expect(pinnedByRepo.get(repo)).toBe(sha);
      expect(ciRepos.has(repo)).toBe(true);
    }

    const usedRepos = new Set(uses.map((ref) => ref.split("@")[0]));
    expect(usedRepos).toEqual(new Set(["actions/checkout", "actions/setup-node", "actions/upload-artifact"]));
  });

  test("hardens checkout, timeout, artifact upload, and env-based input handling with allowlist validation", () => {
    expect(workflow).toMatch(/persist-credentials:\s*false/);
    expect(workflow).toMatch(/^\s+timeout-minutes:\s*(?:[1-9]|[1-5][0-9]|60)\b/m);
    expect(workflow).toMatch(/retention-days:\s*(?:[1-9]|[12][0-9]|30)\b/);
    expect(workflow).toMatch(/if-no-files-found:\s*error/);

    // Inputs are passed via env: and NEVER interpolated directly into any run: shell script.
    expect(workflow).toMatch(/TIER:\s*\$\{\{\s*inputs\.tier\s*\}\}/);
    expect(workflow).toMatch(/STRICT_SIGNING:\s*\$\{\{\s*inputs\.strict_signing\s*\}\}/);

    const runBlocks = extractRunBlocks(workflow);
    expect(runBlocks.length).toBeGreaterThanOrEqual(4);
    for (const block of runBlocks) {
      expect(block).not.toMatch(/\$\{\{\s*inputs\./);
    }

    // Explicit shell allowlist checks for both TIER and STRICT_SIGNING.
    const combinedRun = runBlocks.join("\n");
    expect(combinedRun).toMatch(/case\s+"\$TIER"\s+in[\s\S]*?quick\|review\|full\)/);
    expect(combinedRun).toMatch(/case\s+"\$STRICT_SIGNING"\s+in[\s\S]*?true\|false\)/);

    // Invokes packages/bim-formal tier runner, attestation verifier, and writes step summary.
    expect(combinedRun).toContain("packages/bim-formal/run-tier.mjs");
    expect(combinedRun).toContain("packages/bim-formal/attest-run.mjs");
    expect(combinedRun).toContain("$GITHUB_STEP_SUMMARY");
  });

  test("contains zero Ed25519 references anywhere in the workflow", () => {
    expect(workflow).not.toMatch(/ed25519/i);
  });
});
