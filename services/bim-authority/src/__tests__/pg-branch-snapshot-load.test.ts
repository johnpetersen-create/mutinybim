import { readModelSettings, DEFAULT_SETTINGS, ForkHistoryError, asRevision, type Changeset, type ModelSettings, type ModelState } from "@permitzip/bim-kernel";
import { lineageStateDigest } from "@permitzip/bim-kernel/lineages";
import { PgLineageCheckpointStore, checkpointChunks } from "../lineages/checkpoints";
import { loadBranchHead, type BaseSource } from "../pg-branches";
import type { Sql } from "../pg-store";

function modelAt(id: string, rev: number, settings: ModelSettings = DEFAULT_SETTINGS): ModelState {
  return {
    modelId: id,
    revision: asRevision(rev),
    settings,
    elements: {},
    connections: [],
  };
}

function fakeBranchTx(branchRev: number, ownChangesets: readonly Changeset[] = [], rowSettings: ModelSettings = DEFAULT_SETTINGS): Sql {
  const fn = async (strings: TemplateStringsArray) => {
    const q = strings.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
    if (q.includes("from bim.models")) {
      return [{ revision: String(branchRev), settings: rowSettings, epoch: "2026-12-09T00:00:00Z" }];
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

  test("#828 preserves historical forkState settings instead of overwriting with bim.models.settings, and replays branch settings changesets", async () => {
    const imperial: ModelSettings = { ...DEFAULT_SETTINGS, unitSystem: "imperial" };
    const metric: ModelSettings = { ...DEFAULT_SETTINGS, unitSystem: "metric" };
    const staleRowSettings: ModelSettings = { ...DEFAULT_SETTINGS, unitSystem: "metric", strictProvenance: true };
    const mainUnitsChange: Changeset = {
      revision: asRevision(6),
      baseRevision: asRevision(5),
      idempotencyKey: "main-units-6",
      actor: { id: "u-1", name: "User 1", kind: "human" },
      command: { type: "set_model_unit_system", expected: "imperial", unitSystem: "metric" },
      elements: [],
      readSet: {},
      authored: [],
      intents: [],
      rebased: false,
      committedAt: "2026-12-10T00:00:00Z",
      before: {},
      settings: metric,
      beforeSettings: imperial,
    };

    const base: BaseSource = {
      head: async () => modelAt("site-1", 6, metric),
      changesSince: async () => [mainUnitsChange],
      snapshotSince: async () => ({ head: modelAt("site-1", 6, metric), changes: [mainUnitsChange] }),
    };

    // Branch forked at rev 5 with no own edits: must keep rev 5's imperial settings, not staleRowSettings or Main rev 6's metric.
    const txNoEdits = fakeBranchTx(5, [], staleRowSettings);
    const loaded = await loadBranchHead(txNoEdits, "site-1~br-hist", 5, base);
    expect(loaded.model.settings.unitSystem).toBe("imperial");
    expect(loaded.model.settings.strictProvenance ?? false).toBe(false);

    // Branch with an own settings changeset at rev 6: replays strictProvenance: true on top of historical imperial settings.
    const ownSettingsChange: Changeset = {
      revision: asRevision(6),
      baseRevision: asRevision(5),
      idempotencyKey: "branch-prov-6",
      actor: { id: "u-2", name: "User 2", kind: "human" },
      command: { type: "set_strict_provenance", enabled: true },
      elements: [],
      readSet: {},
      authored: [],
      intents: [],
      rebased: false,
      committedAt: "2026-12-10T00:01:00Z",
      before: {},
      settings: { ...imperial, strictProvenance: true },
      beforeSettings: imperial,
    };
    const txWithOwn = fakeBranchTx(6, [ownSettingsChange], staleRowSettings);
    const loadedOwn = await loadBranchHead(txWithOwn, "site-1~br-hist", 5, base);
    expect(loadedOwn.model.settings.unitSystem).toBe("imperial");
    expect(loadedOwn.model.settings.strictProvenance).toBe(true);
  });

  test("#828 checkpointChunks and PgLineageCheckpointStore round-trip ModelSettings", async () => {
    const stored = {
      ...DEFAULT_SETTINGS, unitSystem: "metric", strictProvenance: true, future: { count: 5 },
      packs: [{ id: "outside", version: "1.0.0", tier: "future", digest: "future:opaque", catalogue: "west" }],
    };
    const branchSettings = readModelSettings(stored);
    const headModel = modelAt("site-1~br-cp", 12, branchSettings);
    const digest = lineageStateDigest(headModel);
    const body = {
      checkpoint: { lineageId: "site-1~br-cp", revision: 12, stateDigest: digest },
      forkRevision: 5,
      elements: [],
      removedIds: [],
      addedConnections: [],
      removedConnections: [],
      settings: branchSettings,
    };

    const chunks = checkpointChunks(body);
    expect(chunks.at(-1)?.settings).toEqual(stored);
    expect(checkpointChunks({ ...body, settings: undefined }).at(-1)?.settings).toBeUndefined();

    // Round-trip through PgLineageCheckpointStore against an in-memory fake Sql.
    const savedHeads: Array<{ model_id: string; revision: string; fork_revision: string; state_digest: string; chunk_count: number }> = [];
    const savedChunks: Array<{ model_id: string; revision: string; chunk: number; body: unknown }> = [];
    const fakeSql = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join(" ").replace(/\s+/g, " ").trim().toLowerCase();
        if (q.includes("to_regclass")) return [{ ok: true }];
        if (q.startsWith("insert into bim.lineage_checkpoints")) {
          savedHeads.push({
            model_id: String(values[0]),
            revision: String(values[1]),
            fork_revision: String(values[2]),
            state_digest: String(values[3]),
            chunk_count: Number(values[5]),
          });
          return [{ "?column?": 1 }];
        }
        if (q.startsWith("insert into bim.lineage_checkpoint_chunks")) {
          savedChunks.push({
            model_id: String(values[0]),
            revision: String(values[1]),
            chunk: Number(values[2]),
            body: values[3],
          });
          return [];
        }
        if (q.includes("from bim.lineage_checkpoints")) {
          return savedHeads.filter((h) => h.model_id === String(values[0]) && Number(h.revision) <= Number(values[1]));
        }
        if (q.includes("from bim.lineage_checkpoint_chunks")) {
          return savedChunks
            .filter((c) => c.model_id === String(values[0]) && c.revision === String(values[1]))
            .sort((a, b) => a.chunk - b.chunk);
        }
        return [];
      },
      {
        json: (v: unknown) => v,
        begin: async <T>(fn: (tx: Sql) => Promise<T>) => fn(fakeSql as unknown as Sql),
      },
    ) as unknown as Sql;

    const store = new PgLineageCheckpointStore(fakeSql);
    await store.write("site-1~br-cp", body);
    const restored = await store.latest("site-1~br-cp", 12);
    expect(restored).not.toBeNull();
    expect(restored?.settings).toEqual(branchSettings);
    expect(restored?.forkRevision).toBe(5);
  });
});
