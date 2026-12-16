/** @jest-environment node */
// Idea 314: the search behind bisect.mts, on made-up commit lines (no chain is rebuilt here).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bisectChain, countChanges, probeChainCounts, ProbeSetupError, sameCounts, SUMMARY_FILE, type ChainCounts } from "../bisect-core.mts";

const GOOD: ChainCounts = { elements: 6417, unexplained: 0 };
const commits = Array.from({ length: 40 }, (_, i) => `c${String(i).padStart(2, "0")}`);
/** A probe whose counts are GOOD before `firstBad`, then `after`; it records what it rebuilt. */
const line = (firstBad: number, after: ChainCounts, later?: { at: number; counts: ChainCounts }) => {
  const calls: string[] = [];
  const probe = async (c: string) => {
    calls.push(c);
    const i = commits.indexOf(c);
    if (later && i >= later.at) return later.counts;
    return i >= firstBad ? after : GOOD;
  };
  return { probe, calls };
};
/** A probe over a short history given as element counts, one per commit (unexplained stays 0). */
const history = (elements: readonly number[]) => {
  const names = elements.map((_, i) => `h${i}`);
  const calls: string[] = [];
  const probe = async (c: string) => {
    calls.push(c);
    return { elements: elements[names.indexOf(c)]!, unexplained: 0 };
  };
  return { names, probe, calls };
};

describe("Station 9 chain bisect (idea 314)", () => {
  it("with one change in the range, names the commit where the element or unexplained count changes", async () => {
    for (const firstBad of [1, 2, 17, 38, 39]) {
      const { probe } = line(firstBad, { elements: 6412, unexplained: 20 });
      const r = await bisectChain(commits, probe);
      expect([firstBad, r.change, r.before]).toStrictEqual([firstBad, commits[firstBad], commits[firstBad - 1]]);
      expect(r.changeCounts).toStrictEqual({ elements: 6412, unexplained: 20 });
    }
  });

  it("an unexplained count that moves with the element count held still is a change too", async () => {
    const { probe } = line(9, { elements: 6417, unexplained: 2 });
    expect((await bisectChain(commits, probe)).change).toBe("c09");
  });

  it("rebuilds no more commits than a binary search needs, and never one twice", async () => {
    const { probe, calls } = line(23, { elements: 6412, unexplained: 20 });
    await bisectChain(commits, probe);
    expect(calls.length).toBeLessThanOrEqual(2 + Math.ceil(Math.log2(commits.length)));
    expect(new Set(calls).size).toBe(calls.length);
  });

  it("reports no change when the endpoints match, after two rebuilds, without checking the commits between", async () => {
    const { probe, calls } = line(99, GOOD);
    const r = await bisectChain(commits, probe);
    expect([r.change, calls]).toStrictEqual([null, ["c00", "c39"]]);
  });

  it("with two changes in the range, the commit it names is an adjacent change: its counts differ and the one before matches", async () => {
    // Mike's case: one commit loses 5 elements and leaves 20 unexplained, a later one adds 2 more unexplained.
    const { probe } = line(12, { elements: 6412, unexplained: 20 }, { at: 30, counts: { elements: 6412, unexplained: 22 } });
    const r = await bisectChain(commits, probe);
    expect(r.change).toBe("c12");
    expect(countChanges(r.changeCounts!, r.bad)).toStrictEqual(["unexplained 20 -> 22 (+2)"]);
  });

  // Mike's two small histories (review of #1033): the fast search finds an adjacent change, not necessarily the first.
  it("100 -> 101 -> 100: the endpoints match, so it reports no change and the 101 between is not checked", async () => {
    const { names, probe, calls } = history([100, 101, 100]);
    const r = await bisectChain(names, probe);
    expect([r.change, r.before, r.changeCounts]).toStrictEqual([null, null, null]);
    expect(calls).toStrictEqual(["h0", "h2"]);
  });

  it("100 -> 101 -> 100 -> 100 -> 101: it reports an adjacent change, the last one, not the first at h1", async () => {
    const { names, probe } = history([100, 101, 100, 100, 101]);
    const r = await bisectChain(names, probe);
    expect([r.before, r.change]).toStrictEqual(["h3", "h4"]);
    // Adjacent: the commit before has the good counts and the one named doesn't.
    const before = r.probed.find((p) => p.commit === r.before)!.counts;
    expect([sameCounts(before, r.good), sameCounts(r.changeCounts!, r.good)]).toStrictEqual([true, false]);
  });

  it("prints each moved count with its difference", () => {
    expect(countChanges(GOOD, { elements: 6412, unexplained: 20 })).toStrictEqual(["elements 6,417 -> 6,412 (-5)", "unexplained 0 -> 20 (+20)"]);
    expect(countChanges(GOOD, GOOD)).toStrictEqual([]);
  });

  it("refuses a range without a good and a bad commit", async () => {
    await expect(bisectChain(["c00"], async () => GOOD)).rejects.toThrow("a good commit and a later bad commit");
  });
});

describe("one probe reads only the summary its own run wrote", () => {
  let out = "";
  const summary = (counts: ChainCounts) => writeFileSync(join(out, SUMMARY_FILE), JSON.stringify({ ...counts, tally: {}, sha256: "x" }));
  beforeEach(() => {
    out = mkdtempSync(join(tmpdir(), "s9-bisect-probe-"));
    // A summary left by an earlier run on this commit.
    summary({ elements: 1, unexplained: 1 });
  });
  afterEach(() => rmSync(out, { recursive: true, force: true }));

  it("a run that exits 1 without writing a summary is a setup failure, not the stale counts", () => {
    expect(() => probeChainCounts(out, () => ({ status: 1, output: "TypeError: boom" }))).toThrow(ProbeSetupError);
    expect(() => probeChainCounts(out, () => ({ status: 1, output: "TypeError: boom" }))).toThrow(/without writing chain-summary\.json/);
  });

  it("a run that exits 0 without writing a summary is a setup failure too", () => {
    expect(() => probeChainCounts(out, () => ({ status: 0, output: "" }))).toThrow(ProbeSetupError);
  });

  it("exit 1 with a fresh summary is a result: the chain differs from expected.json", () => {
    const counts = { elements: 6412, unexplained: 20 };
    expect(probeChainCounts(out, () => (summary(counts), { status: 1, output: "" }))).toStrictEqual(counts);
  });

  it("exit 0 with a fresh summary is a result", () => {
    expect(probeChainCounts(out, () => (summary(GOOD), { status: 0, output: "" }))).toStrictEqual(GOOD);
  });

  it("any other exit is a setup failure, even with a summary written", () => {
    expect(() => probeChainCounts(out, () => (summary(GOOD), { status: 3, output: "SETUP ERROR: no export" }))).toThrow(/exit 3/);
  });

  it("a summary without counts is a setup failure", () => {
    expect(() => probeChainCounts(out, () => (writeFileSync(join(out, SUMMARY_FILE), "{}"), { status: 1, output: "" }))).toThrow(/no element and unexplained counts/);
  });
});
