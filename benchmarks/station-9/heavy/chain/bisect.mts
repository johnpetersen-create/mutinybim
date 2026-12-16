/**
 * SPDX-License-Identifier: Apache-2.0
 *
 * Heavy tier: find an upstream commit that moves the Station 9 chain's counts. Takes a good commit and a later bad
 * one, rebuilds the chain on commits between them (a binary search along main's first-parent line), and prints an
 * adjacent change: a commit whose element count or unexplained count differs from the good commit's while the commit
 * before it has the good counts. It is not necessarily the first: counts that move and move back inside the range are
 * not seen, and when the two ends match it reports no change without checking the commits between.
 *
 *   node node_modules/tsx/dist/cli.mjs benchmarks/station-9/heavy/chain/bisect.mts <good> <bad> [--work <dir>]
 *
 * The chain is pinned: every probe runs this checkout's steps, STEPS.txt, expected.json, run-chain.mts and public
 * export, copied into a scratch worktree checked out at the probed commit, so only the engine changes between
 * probes. The scratch worktree (default: <tmp>/station9-bisect) is kept for the next run; `npm ci` reruns in it only
 * when package-lock.json changes. Each probe takes a full rebuild (about 25 s on a laptop) plus any npm ci.
 * Exit codes: 0 an adjacent change was found, or the endpoints match; 3 setup error or a commit the chain can't run on.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bisectChain, countChanges, probeChainCounts, ProbeSetupError, type ChainCounts } from "./bisect-core.mts";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const workFlag = args.indexOf("--work");
const workArg = workFlag >= 0 ? args[workFlag + 1] : join(tmpdir(), "station9-bisect");
const [goodRef, badRef] = args.filter((_, i) => workFlag < 0 || (i !== workFlag && i !== workFlag + 1));
if (!goodRef || !badRef || !workArg) {
  console.error("usage: bisect.mts <good> <bad> [--work <dir>]");
  process.exit(3);
}
// Absolute once, here: git -C <repo> and the probes' cwd would each read a relative path from a different folder.
const work = resolve(workArg);

const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();
const fail = (why: string): never => {
  console.error(`SETUP ERROR: ${why}`);
  process.exit(3);
};
const repo = git(HERE, "rev-parse", "--show-toplevel");
const commitOf = (ref: string) => {
  const result = spawnSync("git", ["-C", repo, "rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], { encoding: "utf8" });
  if (result.status !== 0) return fail(`cannot resolve commit ${ref}`);
  return result.stdout.trim();
};
const good = commitOf(goodRef);
const bad = commitOf(badRef);
if (spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", good, bad]).status !== 0) fail(`${goodRef} is not an ancestor of ${badRef}`);
const between = git(repo, "rev-list", "--first-parent", "--reverse", `${good}..${bad}`).split("\n").filter(Boolean);
if (!between.length) fail(`no commits from ${goodRef} to ${badRef}`);
// An ancestor through a merge's second parent would create a false boundary at index 0.
if (git(repo, "rev-parse", `${between[0]}^1`) !== good) fail(`${goodRef} is not on the first-parent line of ${badRef}`);
const commits = [good, ...between];
const subject = (c: string) => git(repo, "log", "-1", "--format=%h %s", c);

// The pinned chain: this checkout's chain folder and the public export it compares with.
const CHAIN = relative(repo, HERE);
const EXPORT = relative(repo, join(HERE, "..", "..", "model", "station9-c44-public.json.gz"));
const pinned = [CHAIN, EXPORT].map((p) => ({ from: join(repo, p), to: p }));

// Only a dedicated worktree may undergo forced checkouts and cleaning. Record its
// ownership in Git's worktree metadata, never in a file changed by the probe.
const marker = () => join(git(work, "rev-parse", "--absolute-git-dir"), "station9-bisect");
if (!existsSync(join(work, ".git"))) {
  mkdirSync(dirname(work), { recursive: true });
  const added = spawnSync("git", ["-C", repo, "worktree", "add", "--detach", work, good], { encoding: "utf8" });
  if (added.status !== 0) fail(`cannot create scratch worktree at ${work}: ${added.stderr}`);
  writeFileSync(marker(), realpathSync(work));
} else {
  const common = (dir: string) => realpathSync(git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"));
  if (!existsSync(marker()) || readFileSync(marker(), "utf8") !== realpathSync(work) ||
      common(work) !== common(repo) || realpathSync(work) === realpathSync(repo) ||
      git(work, "rev-parse", "--abbrev-ref", "HEAD") !== "HEAD") {
    fail(`use a new --work directory or this repository's detached Station 9 scratch worktree: ${work}`);
  }
}
const lockHash = () => createHash("sha256").update(readFileSync(join(work, "package-lock.json"))).digest("hex");
const STAMP = join(work, "node_modules", ".station9-bisect-lock");

async function probe(commit: string): Promise<ChainCounts> {
  git(work, "checkout", "--detach", "--force", commit);
  git(work, "clean", "-fdq", "--", "benchmarks");
  for (const p of pinned) cpSync(p.from, join(work, p.to), { recursive: true });
  const lock = lockHash();
  if (!existsSync(STAMP) || readFileSync(STAMP, "utf8") !== lock) {
    console.log(`  ${commit.slice(0, 10)}: npm ci (package-lock.json changed)`);
    if (spawnSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: work, stdio: "ignore", shell: process.platform === "win32" }).status !== 0) fail(`npm ci failed on ${subject(commit)}`);
    writeFileSync(STAMP, lock);
  }
  const out = join(work, ".station9-bisect-out", commit.slice(0, 12));
  // probeChainCounts deletes the summary an earlier run left in `out` and reads only the one this run writes.
  let counts: ChainCounts;
  try {
    counts = probeChainCounts(out, () => {
      const run = spawnSync(process.execPath, ["--no-warnings", join("node_modules", "tsx", "dist", "cli.mjs"), join(CHAIN, "run-chain.mts"), out], { cwd: work, encoding: "utf8" });
      return { status: run.status, output: run.stderr || run.stdout || "" };
    });
  } catch (e) {
    if (e instanceof ProbeSetupError) return fail(`the chain doesn't run on ${subject(commit)}: ${e.message}`);
    throw e;
  }
  console.log(`  ${subject(commit)}: ${counts.elements} elements, ${counts.unexplained} unexplained`);
  return counts;
}

console.log(`Station 9 chain bisect: ${commits.length - 1} commits after ${subject(good)}, up to ${subject(bad)}\n`);
const r = await bisectChain(commits, probe);
console.log("");
if (!r.change) {
  console.log(`No change: endpoints match; interior not checked. ${r.good.elements} elements and ${r.good.unexplained} unexplained on both ${goodRef} and ${badRef}.`);
  console.log(`(${r.probed.length} commits rebuilt.) Counts that move and move back between them are not seen. A change that keeps both counts can still move the model's sha256: run run-chain.mts on ${badRef} for that.`);
} else {
  console.log(`An adjacent change: ${subject(r.change)}`);
  for (const line of countChanges(r.good, r.changeCounts!)) console.log(`  ${line}`);
  console.log(`  the commit before it has the good counts: ${subject(r.before!)}`);
  console.log(`  It is not necessarily the first change: counts that moved and moved back between ${goodRef} and it are not seen.`);
  if (countChanges(r.changeCounts!, r.bad).length) console.log(`  the counts move again later, up to ${badRef}: bisect from ${r.change.slice(0, 10)} to ${badRef} for the next change`);
  console.log(`(${r.probed.length} commits rebuilt.)`);
  console.log(`\nRead that commit: if it meant to change what the steps build, re-pin expected.json and list its elements under engineChanges; if not, it is a regression.`);
}
process.exit(0);
