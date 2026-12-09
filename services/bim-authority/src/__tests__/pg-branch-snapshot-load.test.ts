import { DEFAULT_SETTINGS, ForkHistoryError, asRevision, type Changeset, type ModelState } from "@permitzip/bim-kernel";
import { loadBranchHead, type BaseSource } from "../pg-branches";
import type { Sql } from "../pg-store";

function modelAt(id: string, rev: number): ModelState {
  return {
    modelId: id,
    revision: asRevision(rev),
    settings: DEFAULT_SETTINGS,
    elements: {},
    connections: [],
  };
}

function fakeBranchTx(branchRev: number, ownChangesets: readonly Changeset[] = []): Sql {
  const fn = async (strings: TemplateStringsArray) => {
    const q = strings.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
    if (q.includes("from bim.models")) {
      return [{ revision: String(branchRev), settings: DEFAULT_SETTINGS, epoch: "2026-12-09T00:00:00Z" }];
    }
    if (q.includes("from bim.lineage_checkpoints") || q.includes("to_regclass")) {
      return [];
    }
    if (q.includes("from bim.changesets")) {
      return ownChangesets.map((body) => ({ body }));
    }
    return [];
  };
  return fn as unknown as Sql;
}

describe("loadBranchHead atomic snapshot & ForkHistoryError handling", () => {
  test("passes the caller transaction into BaseSource.snapshotSince so base head and changesets share one snapshot", async () => {
    const tx = fakeBranchTx(5);
    const seenTxs: unknown[] = [];
    const base: BaseSource = {
      head: jest.fn(async () => {
        throw new Error("should not call separate head() when snapshotSince is provided");
      }),
      changesSince: jest.fn(async () => {
        throw new Error("should not call separate changesSince() when snapshotSince is provided");
      }),
      snapshotSince: jest.fn(async (_rev, callerTx) => {
        seenTxs.push(callerTx);
        return { head: modelAt("site-1", 5), changes: [] };
      }),
    };

    const res = await loadBranchHead(tx, "site-1~br-1", 5, base);
    expect(res.model.modelId).toBe("site-1~br-1");
    expect(res.model.revision).toBe(5);
    expect(seenTxs).toEqual([tx]);
  });

  test("propagates ForkHistoryError cleanly when base history has a gap instead of masking it", async () => {
    const tx = fakeBranchTx(5);
    const base: BaseSource = {
      head: async () => modelAt("site-1", 8),
      changesSince: async () => [],
      snapshotSince: async () => ({ head: modelAt("site-1", 8), changes: [] }),
    };

    await expect(loadBranchHead(tx, "site-1~br-missing", 5, base)).rejects.toThrow(ForkHistoryError);
  });
});
