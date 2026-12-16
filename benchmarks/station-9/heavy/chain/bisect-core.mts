/**
 * SPDX-License-Identifier: Apache-2.0
 *
 * The search behind bisect.mts, kept apart so it can be tested without building anything. Given the commits from a
 * good one to a bad one (oldest first) and a probe that rebuilds the chain on one commit, find an adjacent change: a
 * commit whose counts differ from the good commit's while the commit just before it has the good counts, probing as
 * few commits as a binary search needs. The search does not prove it is the first such commit: counts that move
 * and move back inside the range are not seen. Only a scan of every commit can name the first.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

/** What one rebuild of the chain gave: the counts the bisect compares. */
export interface ChainCounts {
  readonly elements: number;
  /** Elements that differ from the public export with no listed reason, plus exported elements not built. */
  readonly unexplained: number;
}

export type Probe = (commit: string) => Promise<ChainCounts>;

export interface BisectResult {
  readonly good: ChainCounts;
  readonly bad: ChainCounts;
  /**
   * An adjacent change: a commit whose counts differ from the good commit's while the one before it has the good
   * counts. Not necessarily the first. Null when the bad commit's counts match the good commit's (the commits between
   * are then not checked).
   */
  readonly change: string | null;
  /** The counts on that commit. */
  readonly changeCounts: ChainCounts | null;
  /** The commit just before it, which has the good counts (the good commit itself when it is the next one). */
  readonly before: string | null;
  /** Every commit probed, in the order probed, with its counts. */
  readonly probed: readonly { readonly commit: string; readonly counts: ChainCounts }[];
}

export const sameCounts = (a: ChainCounts, b: ChainCounts): boolean => a.elements === b.elements && a.unexplained === b.unexplained;

/**
 * `commits` runs from the good commit (index 0) to the bad commit (last), oldest first. When the two ends have the
 * same counts it stops after those two rebuilds: the endpoints match, and the commits between are not checked. When
 * they differ, it keeps one commit with the good counts and one without and halves the gap until they are adjacent,
 * so the commit it names always changes the counts from the good ones. If the counts change more than once in the
 * range, it may name a later change than the first (one that moved them and moved them back is never seen).
 */
export async function bisectChain(commits: readonly string[], probe: Probe): Promise<BisectResult> {
  if (commits.length < 2) throw new Error("bisect needs a good commit and a later bad commit");
  const probed: { commit: string; counts: ChainCounts }[] = [];
  const seen = new Map<number, ChainCounts>();
  const at = async (i: number): Promise<ChainCounts> => {
    const known = seen.get(i);
    if (known) return known;
    const counts = await probe(commits[i]!);
    seen.set(i, counts);
    probed.push({ commit: commits[i]!, counts });
    return counts;
  };
  const good = await at(0);
  const last = commits.length - 1;
  const bad = await at(last);
  if (sameCounts(good, bad)) return { good, bad, change: null, changeCounts: null, before: null, probed };
  // Invariant: commits[lo] has the good counts, commits[hi] doesn't.
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (sameCounts(await at(mid), good)) lo = mid;
    else hi = mid;
  }
  return { good, bad, change: commits[hi]!, changeCounts: seen.get(hi)!, before: commits[lo]!, probed };
}

/** One line per count that moved: "elements 6,413 -> 6,408 (-5)". */
export function countChanges(from: ChainCounts, to: ChainCounts): string[] {
  const fmt = (n: number) => n.toLocaleString("en-US");
  const out: string[] = [];
  for (const k of ["elements", "unexplained"] as const) {
    if (from[k] === to[k]) continue;
    const d = to[k] - from[k];
    out.push(`${k} ${fmt(from[k])} -> ${fmt(to[k])} (${d > 0 ? "+" : ""}${fmt(d)})`);
  }
  return out;
}

/** The chain could not be rebuilt on a commit, so its counts are unknown: a setup failure, not a result. */
export class ProbeSetupError extends Error {}

export const SUMMARY_FILE = "chain-summary.json";

/**
 * Run the chain once into `outDir` and read the counts it wrote. A chain-summary.json already in the folder (from an
 * earlier run on this commit) is deleted first, so the counts read are always this run's. Exit 0 (matches
 * expected.json) and exit 1 (differs) are both results, as long as the run wrote a fresh summary; any other exit, or
 * no summary written, is a setup failure.
 */
export function probeChainCounts(outDir: string, runChain: () => { status: number | null; output: string }): ChainCounts {
  const file = join(outDir, SUMMARY_FILE);
  rmSync(file, { force: true });
  const { status, output } = runChain();
  const tail = output.trim().split("\n").slice(-3).join(" | ");
  if (status !== 0 && status !== 1) throw new ProbeSetupError(`the chain did not run (exit ${status}): ${tail}`);
  if (!existsSync(file)) throw new ProbeSetupError(`the chain exited ${status} without writing ${SUMMARY_FILE}, so it did not finish: ${tail}`);
  let s: any;
  try {
    s = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new ProbeSetupError(`${SUMMARY_FILE} is not readable JSON: ${(e as Error).message}`);
  }
  if (!Number.isInteger(s?.elements) || !Number.isInteger(s?.unexplained)) throw new ProbeSetupError(`${SUMMARY_FILE} has no element and unexplained counts`);
  return { elements: s.elements, unexplained: s.unexplained };
}
